# uncver-onboard-artifact

Onboarding page for the uncver artifact system.

## Overview

Simple HTML landing page for new users getting started with uncver artifacts.

## Usage

This artifact can be served as a static page to onboard new users:

```bash
# Serve locally
python -m http.server 8080

# Or with any static file server
npx serve .
```

## Integration

The onboard artifact is typically the first artifact users encounter. It provides:
- Visual introduction to the uncver ecosystem
- Installation instructions
- Quick start steps

## Artifact Config

```json
{
  "name": "uncver-onboard",
  "description": "Onboarding page for uncver artifacts",
  "container_image": "docker.io/nginx:alpine",
  "local_path": "/tmp/uncver-onboard"
}
```
