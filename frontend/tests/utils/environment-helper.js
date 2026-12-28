import { readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * Environment Helper for managing app URLs across different environments
 */
export class EnvironmentHelper {
  static #appsConfig = null;

  static #loadAppsConfig() {
    if (!this.#appsConfig) {
      const configPath = resolve(__dirname, '../config/apps.json');
      try {
        const configData = readFileSync(configPath, 'utf8');
        this.#appsConfig = JSON.parse(configData);
      } catch (error) {
        throw new Error(`Failed to load apps configuration from ${configPath}: ${error.message}`);
      }
    }
    return this.#appsConfig;
  }

  static getAppUrls(appName, environment = 'staging') {
    const appsConfig = this.#loadAppsConfig();
    const app = appsConfig[appName];

    if (!app) {
      throw new Error(`App '${appName}' not found in configuration. Available apps: ${Object.keys(appsConfig).join(', ')}`);
    }

    if (!app[environment]) {
      const availableEnvs = Object.keys(app).filter(key => key !== 'name');
      throw new Error(`Environment '${environment}' not found for app '${appName}'. Available environments: ${availableEnvs.join(', ')}`);
    }

    return app[environment];
  }

  static getFrontendUrl(appName, environment = 'staging') {
    const urls = this.getAppUrls(appName, environment);
    if (!urls.frontend) {
      throw new Error(`Frontend URL not configured for app '${appName}' in environment '${environment}'`);
    }
    return urls.frontend;
  }

  static getAppDisplayName(appName) {
    const appsConfig = this.#loadAppsConfig();
    const app = appsConfig[appName];

    if (!app) {
      throw new Error(`App '${appName}' not found in configuration`);
    }

    return app.name || appName;
  }

  static getAvailableApps() {
    return Object.keys(this.#loadAppsConfig());
  }

  static getAvailableEnvironments(appName) {
    const app = this.#loadAppsConfig()[appName];

    if (!app) {
      throw new Error(`App '${appName}' not found in configuration`);
    }

    return Object.keys(app).filter(key => typeof app[key] === 'object' && app[key] !== null);
  }

  static isValidAppEnvironment(appName, environment) {
    try {
      this.getAppUrls(appName, environment);
      return true;
    } catch {
      return false;
    }
  }
}
