/**
 * Uninstall Command
 * Removes UActions from the local machine
 */
import { Command } from 'commander';
import inquirer from 'inquirer';
import { execSync } from 'child_process';
import { existsSync, rmSync } from 'fs';
import { join } from 'path';
import { homedir } from 'os';
import { getLogger } from '../utils/logger';

const logger = getLogger();

export function createUninstallCommand(program: Command): void {
  program
    .command('uninstall')
    .description('Remove UActions from this machine')
    .option('-y, --yes', 'Skip confirmation and uninstall everything')
    .option('--keep-config', 'Keep configuration and domain entries')
    .option('--keep-data', 'Keep deployed apps and data')
    .action(async (options) => {
      const configDir = join(homedir(), '.uactions');
      const uactionsPath = join(homedir(), 'uactions');

      logger.banner('UActions Uninstall');

      let shouldProceed = options.yes;

      if (!shouldProceed) {
        const { confirm } = await inquirer.prompt([{
          type: 'confirm',
          name: 'confirm',
          message: 'This will remove UActions, stop all containers, and clean up configuration. Continue?',
          default: false,
        }]);
        shouldProceed = confirm;
      }

      if (!shouldProceed) {
        logger.info('Uninstall cancelled');
        return;
      }

      try {
        logger.section('Stopping containers');

        // Stop Traefik
        try {
          execSync('podman stop uactions-traefik 2>/dev/null || true', { stdio: 'pipe' });
          execSync('podman rm uactions-traefik 2>/dev/null || true', { stdio: 'pipe' });
          logger.info('Stopped Traefik');
        } catch {
          // Ignore
        }

        // Stop all UActions containers
        try {
          const containers = execSync(
            'podman ps -a --format "{{.Names}}" | grep -E "^(uactions-|deploy-)" 2>/dev/null || true',
            { encoding: 'utf-8', stdio: 'pipe' }
          );
          for (const name of containers.trim().split('\n')) {
            if (name) {
              execSync(`podman stop "${name}" 2>/dev/null || true`, { stdio: 'pipe' });
              execSync(`podman rm "${name}" 2>/dev/null || true`, { stdio: 'pipe' });
              logger.info(`Stopped: ${name}`);
            }
          }
        } catch {
          // Ignore
        }

        // Remove network
        try {
          execSync('podman network rm traefik-network 2>/dev/null || true', { stdio: 'pipe' });
        } catch {
          // Ignore
        }

        if (!options.keepConfig) {
          logger.section('Removing configuration');
          
          // Remove config directory
          if (existsSync(configDir)) {
            rmSync(configDir, { recursive: true, force: true });
            logger.success(`Removed: ${configDir}`);
          }

          // Clean hosts file
          try {
            const hostsFile = '/etc/hosts';
            execSync(
              `grep -v "# uactions:" /etc/hosts | sudo tee "${hostsFile}" > /dev/null 2>&1 || true`,
              { stdio: 'pipe' }
            );
            logger.info('Cleaned hosts file');
          } catch {
            logger.warn('Could not clean hosts file (may need sudo)');
          }
        }

        if (!options.keepData) {
          logger.section('Removing data');
          
          // Remove uactions directory
          if (existsSync(uactionsPath)) {
            rmSync(uactionsPath, { recursive: true, force: true });
            logger.success(`Removed: ${uactionsPath}`);
          }
        }

        logger.banner('UActions Uninstalled');
        logger.info('To reinstall: npm link @uncver/actions');
      } catch (error) {
        logger.error(`Uninstall failed: ${error}`);
        process.exit(1);
      }
    });
}