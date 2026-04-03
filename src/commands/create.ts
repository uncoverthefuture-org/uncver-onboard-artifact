/**
 * Create Command
 * Create a new artifact
 */
import { Command } from 'commander';
import { writeFileSync, existsSync } from 'fs';
import { join, isAbsolute, resolve } from 'path';
import { UActionsWatcher } from '../services/watcher';
import { getLogger } from '../utils/logger';
import type { ArtifactConfig } from '../types';

const logger = getLogger();

export function createCreateCommand(program: Command): void {
  program
    .command('create <name>')
    .description('Create a new artifact in the uactions folder')
    .option('-s, --source <url>', 'Source URL (git repo, tarball, or local path)', '')
    .option('-d, --domain <subdomain>', 'Subdomain for deployment')
    .option('-p, --port <port>', 'Container port', '8080')
    .option('-t, --type <type>', 'Project type (php-laravel, node, python, static, files)', 'static')
    .option('-f, --files <path>', 'Local folder to serve as static files')
    .option('--quick', 'Quick create: serve current directory as static files')
    .action(async (name, options) => {
      const watcher = new UActionsWatcher();

      // Handle quick mode - serve current directory
      let sourceUrl = options.source;
      let artifactType = options.type;
      
      if (options.quick) {
        const currentDir = process.cwd();
        sourceUrl = `file://${currentDir}`;
        artifactType = 'files';
        logger.info(`Using current directory: ${currentDir}`);
      } else if (options.files) {
        // Handle local files path
        const filesPath = options.files;
        if (existsSync(filesPath)) {
          sourceUrl = `file://${isAbsolute(filesPath) ? filesPath : resolve(filesPath)}`;
          artifactType = 'files';
          logger.info(`Using local folder: ${filesPath}`);
        } else {
          logger.error(`Path does not exist: ${filesPath}`);
          process.exit(1);
        }
      } else if (!sourceUrl) {
        // Default for static type
        sourceUrl = 'https://github.com/uncoverthefuture-org/static-server.git';
      }

      // Generate subdomain from name if not provided
      const subdomain = options.domain || name.toLowerCase().replace(/[^a-z0-9]/g, '-');

      const artifact: ArtifactConfig = {
        version: '1.0.0',
        name,
        source: {
          url: sourceUrl,
        },
        domain: {
          subdomain,
          public: false,
        },
        container: {
          port: parseInt(options.port, 10),
          dockerfile: artifactType === 'files' ? './Dockerfile' : './Dockerfile',
        },
        build: {
          autoBuild: true,
        },
      };

      // For files type, use a simple nginx static server
      if (artifactType === 'files') {
        artifact.container!.dockerfile = './Dockerfile';
        artifact.build!.command = 'nginx -g "daemon off;"';
      }

      try {
        const folderPath = await watcher.createArtifactFolder(name);
        const artifactPath = join(folderPath, 'artifact.json');

        if (existsSync(artifactPath)) {
          logger.error(`Artifact already exists: ${artifactPath}`);
          logger.info('Use "uactions deploy" to deploy it');
          process.exit(1);
        }

        writeFileSync(artifactPath, JSON.stringify(artifact, null, 2));
        
        // For files type, create a simple Dockerfile
        if (artifactType === 'files') {
          const dockerfilePath = join(folderPath, 'Dockerfile');
          const dockerfileContent = `FROM nginx:alpine
COPY . /usr/share/nginx/html
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
`;
          writeFileSync(dockerfilePath, dockerfileContent);
          logger.info(`Created Dockerfile for static files`);
        }

        logger.success(`Created artifact: ${artifactPath}`);
        logger.info(`Name: ${name}`);
        logger.info(`Subdomain: ${subdomain}`);
        logger.info(`Source: ${sourceUrl}`);
        logger.info(`Type: ${artifactType}`);
        logger.info('');
        logger.info('Next steps:');
        logger.info(`1. Edit ${artifactPath} if needed`);
        logger.info(`2. Run: uactions deploy ${name}`);
      } catch (error) {
        logger.error(`Failed to create artifact: ${error}`);
        process.exit(1);
      }
    });
}
