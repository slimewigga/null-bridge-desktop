import { lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';

const isRecord = value =>
  value !== null &&
  typeof value === 'object' &&
  !Array.isArray(value);

const deviceName =
  /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|(?:COM|LPT)[0-9¹²³]) *(?:\.|$)/i;

function projectSegments(value) {
  if (
    typeof value !== 'string' ||
    path.win32.isAbsolute(value) ||
    path.posix.isAbsolute(value)
  ) {
    throw new Error('Project path must be relative to the bridge root');
  }

  const parts = value.split(/[\\/]/);

  if (parts[0] === '.') parts.shift();

  if (
    !parts.length ||
    parts.some(part =>
      !part ||
      /[. ]$/.test(part) ||
      /[<>:"|?*\x00-\x1f\p{Surrogate}]/u.test(part) ||
      deviceName.test(part)
    )
  ) {
    throw new Error('Invalid project path component');
  }

  return parts;
}

export function resolveProjectDir(root, config, projectId) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) {
    throw new Error('Bridge root must be an absolute path');
  }

  if (
    typeof projectId !== 'string' ||
    !/^[A-Za-z0-9_-]+$/.test(projectId) ||
    projectId === 'prototype' ||
    Object.hasOwn(Object.prototype, projectId)
  ) {
    throw new Error('Invalid project ID');
  }

  if (
    !isRecord(config) ||
    !Object.hasOwn(config, 'projects') ||
    !isRecord(config.projects) ||
    !Object.hasOwn(config.projects, projectId)
  ) {
    throw new Error('Unknown project ID');
  }

  const project = config.projects[projectId];

  if (
    !isRecord(project) ||
    !Object.hasOwn(project, 'enabled') ||
    project.enabled !== true ||
    !Object.hasOwn(project, 'path')
  ) {
    throw new Error('Project is disabled or misconfigured');
  }

  const parts = projectSegments(project.path);
  const base = realpathSync.native(root);

  let dir = base;

  for (const part of parts) {
    dir = path.join(dir, part);

    const entry = lstatSync(dir);

    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error('Project path must contain only real directories');
    }
  }

  const canonical = realpathSync.native(dir);
  const relative = path.relative(base, canonical);

  if (
    !relative ||
    relative === '..' ||
    relative.startsWith('..' + path.sep) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Project directory must be strictly inside the bridge root');
  }

  return canonical;
}