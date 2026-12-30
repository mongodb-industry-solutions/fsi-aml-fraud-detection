"""Live smoke test, run by Drone inside the deployed AML backend container."""

import json
import os
import sys
import time
import traceback
import uuid
from datetime import datetime, timezone
from urllib.parse import unquote, urlsplit

import requests
from dotenv import dotenv_values

FRAUD_URL = "http://localhost:8000"
AML_URL = "http://localhost:8001"
FRONTEND_URL = "http://localhost:8080"

SECRET_ENV_VARS = (
    "MONGODB_URI",
    "AML_MONGODB_URI",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_SECURITY_TOKEN",
)
DOTENV_SECRETS = {name.upper(): value for name, value in dotenv_values(".env").items() if name}
SECRET_NAME_PARTS = ("SECRET", "TOKEN", "PASSWORD", "PASSWD", "API_KEY", "ACCESS_KEY", "PRIVATE_KEY")
SESSION = requests.Session()
SESSION.trust_env = False  # Localhost checks must not use proxies or .netrc credentials.


def redact(text):
    secrets = {
        name: value
        for name, value in os.environ.items()
        if value and (name in SECRET_ENV_VARS or any(part in name.upper() for part in SECRET_NAME_PARTS))
    }
    # Keep .env values separate so they never replace a different deployed value.
    secrets.update({f"{name}_DOTENV": value for name, value in DOTENV_SECRETS.items() if value})
    for uri_name in ("MONGODB_URI", "AML_MONGODB_URI"):
        for source, uri in (("ENV", os.environ.get(uri_name)), ("DOTENV", DOTENV_SECRETS.get(uri_name))):
            try:
                password = urlsplit(uri or "").password
            except ValueError:
                password = None
            secrets[f"{uri_name}_{source}_PASSWORD"] = password
            secrets[f"{uri_name}_{source}_PASSWORD_DECODED"] = unquote(password) if password else None
    for name, value in sorted(secrets.items(), key=lambda item: len(item[1] or ""), reverse=True):
        if value:
            text = text.replace(value, f"<{name}>")
    return text


def print_redacted_traceback(kind, error, trace):
    sys.stderr.write(redact("".join(traceback.format_exception(kind, error, trace))))


# Drone does not mask application secrets in an uncaught traceback.
sys.excepthook = print_redacted_traceback


def request_json(method, url, **kwargs):
    kwargs.setdefault("timeout", 120)
    response = SESSION.request(method, url, **kwargs)
    if not response.ok:
        # Error bodies can contain connection strings or backend exception details.
        raise AssertionError(f"{method} {url} returned HTTP {response.status_code}")
    return response.json()


def wait_for_services():
    """A completed rollout does not guarantee that every container is listening."""
    for url in (FRONTEND_URL, f"{FRAUD_URL}/", f"{AML_URL}/health"):
        for _ in range(30):
            try:
                SESSION.get(url, timeout=2).raise_for_status()
                break
            except requests.RequestException:
                time.sleep(2)
        else:
            raise AssertionError(f"{url} did not come up")
    print("ok  frontend and both backends are up")


def check_fraud_flow():
    """Normal transaction: customer lookup, live Titan embedding and transaction vector search."""
    customers = request_json(
        "GET", f"{FRAUD_URL}/customers/", params={"limit": 10, "behavioral_source": "fraud"}
    )
    assert customers, "No fraud customers returned"
    customer = min(
        customers,
        key=lambda item: item.get("riskProfile", {}).get("overall", {}).get("score") or 0,
    )
    profile = customer.get("behavioralProfile", {})
    patterns = profile.get("transaction_patterns", {})
    locations = patterns.get("usual_transaction_locations", [])
    devices = profile.get("devices", [])

    location = locations[0] if locations else {}
    device = devices[0] if devices else {}
    transaction = {
        "customer_id": customer["customerId"],
        "transaction_id": f"smoke-{uuid.uuid4().hex}",
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "amount": float(patterns.get("avg_transaction_amount") or 100),
        "currency": "USD",
        "merchant": {
            "name": "Smoke Test Store",
            "category": (patterns.get("common_merchant_categories") or ["retail"])[0],
            "id": f"smoke-{uuid.uuid4().hex[:12]}",
        },
        "location": {
            "city": location.get("city", "New York"),
            "state": location.get("state", "NY"),
            "country": location.get("country", "USA"),
            "coordinates": location.get("location", {}),
        },
        "device_info": {
            "device_id": device.get("device_id", "smoke-device"),
            "type": device.get("type", "desktop"),
            "os": device.get("os", "macOS"),
            "browser": device.get("browser", "Chrome"),
            "ip": (device.get("ip_range") or ["127.0.0.1"])[0],
        },
        "transaction_type": "purchase",
        "payment_method": "card",
        "status": "completed",
    }
    result = request_json("POST", f"{FRAUD_URL}/transactions/evaluate", json=transaction)
    assessment = result.get("risk_assessment", {})
    assert isinstance(assessment.get("score"), (int, float)), "Missing fraud risk score"
    assert "customer_not_found" not in assessment.get("flags", []), "Customer lookup failed"
    assert result.get("similar_transactions_count", 0) > 0, "Transaction vector search returned no matches"
    print("ok  fraud evaluation, Titan embedding and transaction vector search")


def check_aml_data():
    """The BIAN collection triplet must join entities, transactions and relationships."""
    data = request_json("GET", f"{AML_URL}/agents/entities/investigable")
    entities = data.get("entities", [])
    assert entities, "No investigable entities returned"
    flagged = next((entity for entity in entities if entity.get("red_flag_tags")), None)
    assert flagged, "No entity has fraud-evaluation red flags; check FRAUD_EVAL_COLLECTION"

    entity_id = flagged["entityId"]
    activity = request_json("GET", f"{AML_URL}/transactions/{entity_id}/transactions", params={"limit": 1})
    assert activity.get("transactions"), f"No transaction activity for {entity_id}"

    # Use the same network endpoint as the frontend, not the legacy /relationships API.
    candidates = [flagged] + [entity for entity in entities if entity is not flagged]
    for candidate in candidates[:10]:
        network_entity_id = candidate["entityId"]
        network = request_json(
            "GET",
            f"{AML_URL}/network/{network_entity_id}",
            params={"max_depth": 1, "min_strength": 0, "include_risk_analysis": "false"},
        )
        if network.get("edges"):
            break
    else:
        raise AssertionError("No relationship network edges found for investigable entities")
    print("ok  BIAN entity, transaction and relationship joins")
    return flagged


def check_search(entity):
    name = entity.get("name", {}).get("full")
    assert name, f"Entity {entity['entityId']} has no full name"
    search = request_json(
        "POST",
        f"{AML_URL}/api/v1/resolution/comprehensive-search",
        json={
            "entity": {
                "fullName": name,
                "entityType": (entity.get("entityType") or "individual").lower(),
            },
            "searchConfig": {
                "enableAtlasSearch": True,
                "enableVectorSearch": True,
                "maxResults": 5,
                "confidenceThreshold": 0.3,
                "includeNetworkHints": True,
            },
        },
    )
    assert search.get("atlasResults"), "Comprehensive search returned no Atlas Search matches"
    assert search.get("vectorResults"), "Comprehensive search returned no vector matches"
    assert search.get("hybridResults"), "Comprehensive search returned no hybrid matches"

    similar = request_json(
        "POST",
        f"{AML_URL}/search/vector/find_similar_by_entity",
        json={"entity_id": entity["entityId"], "limit": 5, "embedding_type": "identifier"},
    )
    assert similar.get("similar_entities"), "Entity vector search returned no matches"

    typologies = request_json("GET", f"{AML_URL}/agents/typologies")
    assert typologies.get("typologies"), "Agent typology library is empty"
    print("ok  comprehensive entity search, similar profiles and agent reference data")


def check_chat_flow():
    """Exercise Bedrock, LangGraph and MongoDB checkpointing without launching a full SAR case."""
    thread_id = f"smoke-{uuid.uuid4().hex[:12]}"
    seen = []
    response_text_length = 0
    with SESSION.post(
        f"{AML_URL}/agents/chat",
        json={
            "message": "Reply with exactly OK. Do not use tools or create an artifact.",
            "thread_id": thread_id,
        },
        stream=True,
        timeout=(10, 180),
    ) as response:
        response.raise_for_status()
        for line in response.iter_lines(decode_unicode=True):
            if not line or not line.startswith("data: "):
                continue
            event = json.loads(line[6:])
            event_type = event.get("type")
            seen.append(event_type)
            assert event_type != "error", "Chat agent returned an error; inspect AML backend logs"
            if event_type == "token":
                response_text_length += len(event.get("content") or "")
            if event_type == "done":
                assert response_text_length > 0, f"Chat agent returned no text. Events: {seen}"
                print("ok  Bedrock chat agent and MongoDB checkpointing")
                return
    raise AssertionError(f"Chat agent never finished. Events: {seen}")


def main():
    wait_for_services()
    check_fraud_flow()
    entity = check_aml_data()
    check_search(entity)
    check_chat_flow()
    print("Smoke test passed")


if __name__ == "__main__":
    main()
