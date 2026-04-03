/**
 * Traefik Manager
 * Sets up and manages Traefik reverse proxy locally
 * Based on setup-traefik.sh from uactions
 */
import { execSync } from 'child_process';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import type { UActionsConfig } from '../types';
import { getLogger } from '../utils/logger';

const logger = getLogger();

export interface TraefikStatus {
  running: boolean;
  version?: string;
  containerId?: string;
  ports?: string[];
  dashboardUrl?: string;
}

export class TraefikManager {
  private config: UActionsConfig;
  private configDir: string;
  private dataDir: string;
  private traefikYmlPath: string;
  private acmeJsonPath: string;

  constructor(config: UActionsConfig) {
    this.config = config;
    this.configDir = join(homedir(), '.uactions', 'traefik');
    this.dataDir = join(homedir(), '.uactions', 'traefik', 'data');
    this.traefikYmlPath = join(this.configDir, 'traefik.yml');
    this.acmeJsonPath = join(this.dataDir, 'acme.json');
    
    this.ensureDirectories();
  }

  /**
   * Ensure config directories exist
   */
  private ensureDirectories(): void {
    if (!existsSync(this.configDir)) {
      mkdirSync(this.configDir, { recursive: true });
    }
    if (!existsSync(this.dataDir)) {
      mkdirSync(this.dataDir, { recursive: true });
    }
  }

  /**
   * Check if Traefik is running
   */
  isRunning(): boolean {
    try {
      execSync('podman container exists uactions-traefik', { stdio: 'pipe' });
      const status = execSync(
        'podman inspect -f "{{.State.Status}}" uactions-traefik',
        { encoding: 'utf-8', stdio: 'pipe' }
      );
      return status.trim() === 'running';
    } catch {
      return false;
    }
  }

  /**
   * Get Traefik status
   */
  getStatus(): TraefikStatus {
    try {
      if (!this.isRunning()) {
        return { running: false };
      }

      const output = execSync(
        'podman inspect uactions-traefik --format "{{.Id}}|{{.NetworkSettings.Ports}}"',
        { encoding: 'utf-8', stdio: 'pipe' }
      );
      
      const [containerId] = output.trim().split('|');
      const dashboardUrl = this.config.traefik.dashboardEnabled 
        ? 'http://localhost:8080'
        : undefined;

      return {
        running: true,
        version: this.config.traefik.version,
        containerId: containerId?.slice(0, 12),
        dashboardUrl,
      };
    } catch {
      return { running: false };
    }
  }

  /**
   * Generate traefik.yml configuration
   */
  private generateConfig(httpPort: number = 80, httpsPort: number = 443): string {
    const useAcme = this.config.traefik.acmeEmail ? true : false;
    
    // Use file provider instead of docker provider (Podman socket issue on macOS)
    const providersSection = `
providers:
  file:
    directory: /etc/traefik/dynamic
    watch: true
`;

    const entrypointsSection = `
entryPoints:
  web:
    address: ":${httpPort}"
  websecure:
    address: ":${httpsPort}"
`;

    const apiSection = `
api:
  dashboard: ${this.config.traefik.dashboardEnabled}
  insecure: ${this.config.traefik.dashboardEnabled}
`;

    const pingSection = `
ping:
  entryPoint: "web"
`;

    const logSection = `
log:
  level: INFO
`;

    const acmeSection = useAcme ? `
certificatesResolvers:
  letsencrypt:
    acme:
      email: "${this.config.traefik.acmeEmail}"
      storage: "/letsencrypt/acme.json"
      tlsChallenge: {}
` : '';

    return `global:
  checkNewVersion: false
  sendAnonymousUsage: false

${entrypointsSection}
${providersSection}
${apiSection}
${pingSection}
${logSection}
${acmeSection}
`;
  }

  /**
   * Check if a port is in use
   */
  private hasPortConflict(port: number): boolean {
    try {
      execSync(`lsof -Pi :${port} -sTCP:LISTEN -t 2>/dev/null || netstat -tuln 2>/dev/null | grep :${port}`, { stdio: 'pipe' });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Find an available port starting from a given port
   */
  private findAvailablePort(startPort: number): number {
    for (let port = startPort; port < startPort + 100; port++) {
      if (!this.hasPortConflict(port)) {
        return port;
      }
    }
    return startPort;
  }

  /**
   * Start Traefik
   */
  async start(): Promise<boolean> {
    // Clean up any existing container with same name
    try {
      execSync('podman rm -f uactions-traefik 2>/dev/null || true', { stdio: 'pipe' });
    } catch {
      // Ignore
    }

    if (this.isRunning()) {
      logger.info('Traefik is already running');
      return true;
    }

    // Determine ports - fallback for rootless podman
    let httpPort = 80;
    let httpsPort = 443;
    
    if (this.hasPortConflict(80)) {
      httpPort = 8080;
      logger.info('Port 80 not available, using: 8080');
    }
    if (this.hasPortConflict(443)) {
      httpsPort = 8443;
      logger.info('Port 443 not available, using: 8443');
    }

    // Find available dashboard port if enabled
    let dashboardPort = 8080;
    if (this.config.traefik.dashboardEnabled) {
      if (this.hasPortConflict(8080)) {
        dashboardPort = this.findAvailablePort(9000);
        logger.info(`Port 8080 in use, using dashboard port: ${dashboardPort}`);
      }
    }

    // Write configuration
    const config = this.generateConfig(httpPort, httpsPort);
    writeFileSync(this.traefikYmlPath, config);
    
    // Ensure acme.json exists and has correct permissions
    if (!existsSync(this.acmeJsonPath)) {
      writeFileSync(this.acmeJsonPath, '{}');
    }
    try {
      execSync(`chmod 600 "${this.acmeJsonPath}"`, { stdio: 'pipe' });
    } catch {
      // Ignore permission errors
    }

    // Create dynamic config for routing
    const dynamicDir = join(this.configDir, 'dynamic');
    if (!existsSync(dynamicDir)) {
      mkdirSync(dynamicDir, { recursive: true });
    }

    const baseDomain = this.config.baseDomain;
    const staticHtmlDir = join(this.configDir, 'static');
    if (!existsSync(staticHtmlDir)) {
      mkdirSync(staticHtmlDir, { recursive: true });
    }

    // Create welcome HTML - small floating widget style
    const welcomeHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>UActions Widget</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    html, body { 
      width: 120px; height: 120px; overflow: hidden;
      background: transparent;
    }
    body {
      display: flex; align-items: center; justify-content: center;
      font-family: -apple-system, BlinkMacSystemFont, sans-serif;
    }
    .widget {
      width: 100px; height: 100px;
      border-radius: 20px;
      background: linear-gradient(135deg, rgba(102, 126, 234, 0.9), rgba(118, 75, 162, 0.9), rgba(249, 115, 22, 0.9));
      display: flex; flex-direction: column; align-items: center; justify-content: center;
      box-shadow: 0 8px 32px rgba(102, 126, 234, 0.5), 0 0 0 4px rgba(255,255,255,0.1);
      transition: transform 0.3s ease, box-shadow 0.3s ease;
      cursor: pointer;
    }
    .widget:hover {
      transform: scale(1.05);
      box-shadow: 0 12px 40px rgba(102, 126, 234, 0.6), 0 0 0 6px rgba(255,255,255,0.15);
    }
    .logo {
      width: 40px; height: 40px;
      border-radius: 50%;
      background: rgba(255,255,255,0.2);
      display: flex; align-items: center; justify-content: center;
    }
    .logo span { font-size: 1.2rem; color: white; font-weight: 700; }
    .label { 
      color: rgba(255,255,255,0.9); font-size: 0.65rem; 
      margin-top: 4px; font-weight: 500;
    }
    .status {
      width: 6px; height: 6px;
      background: #4ade80;
      border-radius: 50%;
      margin-top: 6px;
      animation: pulse 2s infinite;
    }
    @keyframes pulse {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.5; }
    }
  </style>
</head>
<body>
  <div class="widget" onclick="window.open('http://${baseDomain}', '_blank')">
    <div class="logo"><span>U</span></div>
    <div class="label">UActions</div>
    <div class="status"></div>
  </div>
</body>
</html>`;
    writeFileSync(join(staticHtmlDir, 'index.html'), welcomeHtml);

    // Create routes configuration
    const routesPath = join(dynamicDir, 'routes.yaml');
    const routesConfig = `
http:
  routers:
    start-page:
      rule: "Host(\`start.${baseDomain}\`)"
      service: static-service
      entryPoints:
        - web
    base-domain:
      rule: "Host(\`${baseDomain}\`)"
      service: static-service
      entryPoints:
        - web
    traefik-dash:
      rule: "Host(\`traefik.${baseDomain}\`)"
      service: api@internal
      entryPoints:
        - web

  services:
    static-service:
      loadBalancer:
        servers:
          - url: "http://host.docker.internal:8888"
`;
    writeFileSync(routesPath, routesConfig);

    logger.info('Starting Traefik...');

    try {
      // Create network if it doesn't exist
      try {
        execSync('podman network exists traefik-network', { stdio: 'pipe' });
      } catch {
        execSync('podman network create traefik-network', { stdio: 'pipe' });
        logger.success('Created traefik-network');
      }

      // Start welcome/static server container
      const staticHtmlDir = join(this.configDir, 'static');
      try {
        execSync('podman rm -f uactions-welcome 2>/dev/null || true', { stdio: 'pipe' });
        execSync(
          `podman run -d --name uactions-welcome --network traefik-network -p 8888:80 -v "${staticHtmlDir}:/usr/share/nginx/html:ro" nginx:alpine`,
          { stdio: 'pipe' }
        );
        logger.success('Welcome page container started');
      } catch (error) {
        logger.warn(`Could not start welcome container: ${error}`);
      }

      // Start Traefik container
      const runArgs = [
        'run', '-d',
        '--name', 'uactions-traefik',
        '--restart', 'unless-stopped',
        '-p', `${httpPort}:80`,
        '-p', `${httpsPort}:443`,
      ];

      if (this.config.traefik.dashboardEnabled) {
        runArgs.push('-p', `${dashboardPort}:8080`);
      }

      runArgs.push(
        '-v', `${this.traefikYmlPath}:/etc/traefik/traefik.yml:ro`,
        '-v', `${this.dataDir}:/letsencrypt`,
        '-v', `${this.configDir}/dynamic:/etc/traefik/dynamic:ro`,
        '--network', 'traefik-network',
        `docker.io/traefik:${this.config.traefik.version}`
      );

      execSync(`podman ${runArgs.join(' ')}`, { stdio: 'inherit' });

      // Wait for Traefik to be ready
      await this.waitForReady();

      logger.success('Traefik started successfully');
      
      if (this.config.traefik.dashboardEnabled) {
        logger.info(`Dashboard available at http://localhost:${dashboardPort}`);
      }

      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`Failed to start Traefik: ${message}`);
      return false;
    }
  }

  /**
   * Stop Traefik
   */
  stop(): boolean {
    try {
      execSync('podman stop uactions-traefik 2>/dev/null || true', { stdio: 'pipe' });
      execSync('podman rm uactions-traefik 2>/dev/null || true', { stdio: 'pipe' });
      logger.success('Traefik stopped');
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Restart Traefik
   */
  async restart(): Promise<boolean> {
    this.stop();
    return this.start();
  }

  /**
   * Wait for Traefik to be ready
   */
  private async waitForReady(): Promise<void> {
    const maxAttempts = 30;
    const delay = 1000;

    for (let i = 0; i < maxAttempts; i++) {
      try {
        // Check if container is running
        const status = execSync(
          'podman inspect -f "{{.State.Status}}" uactions-traefik',
          { encoding: 'utf-8', stdio: 'pipe' }
        );
        
        if (status.trim() === 'running') {
          // Try to ping Traefik
          try {
            execSync('curl -s http://localhost:80/ping', { stdio: 'pipe', timeout: 5000 });
            return;
          } catch {
            // Not ready yet
          }
        }
      } catch {
        // Container not ready
      }
      
      await new Promise(resolve => setTimeout(resolve, delay));
    }
    
    throw new Error('Traefik did not become ready in time');
  }

  /**
   * Get Traefik logs
   */
  getLogs(tail: number = 50): string {
    try {
      return execSync(
        `podman logs --tail=${tail} uactions-traefik 2>&1`,
        { encoding: 'utf-8', stdio: 'pipe' }
      );
    } catch {
      return 'No logs available';
    }
  }

  /**
   * Check if Traefik is installed (Podman has the image)
   */
  isInstalled(): boolean {
    try {
      const output = execSync(
        `podman images docker.io/traefik:${this.config.traefik.version} --format "{{.Repository}}"`,
        { encoding: 'utf-8', stdio: 'pipe' }
      );
      return output.includes('traefik');
    } catch {
      return false;
    }
  }

  /**
   * Pull Traefik image
   */
  async pullImage(): Promise<boolean> {
    try {
      logger.info(`Pulling Traefik image v${this.config.traefik.version}...`);
      execSync(`podman pull docker.io/traefik:${this.config.traefik.version}`, { stdio: 'inherit' });
      return true;
    } catch (error) {
      logger.error(`Failed to pull Traefik image: ${error}`);
      return false;
    }
  }

  /**
   * Cleanup Traefik configuration and data
   */
  cleanup(): void {
    this.stop();
    
    try {
      if (existsSync(this.configDir)) {
        // Keep acme.json but remove other configs
        const files = execSync(`ls -1 "${this.configDir}"`, { encoding: 'utf-8', stdio: 'pipe' }).split('\n');
        for (const file of files) {
          if (file && file !== 'acme.json' && file !== 'data') {
            try {
              unlinkSync(join(this.configDir, file));
            } catch {
              // Ignore
            }
          }
        }
      }
      logger.success('Traefik configuration cleaned up');
    } catch {
      // Ignore cleanup errors
    }
  }
}