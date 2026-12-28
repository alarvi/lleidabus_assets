#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';

const REQUIRED_DATA_FILES = ['parades.json', 'rutes.json'];
const OPTIONAL_DATA_FILES = ['route-shapes.json'];
const ALL_DATA_FILES = [...REQUIRED_DATA_FILES, ...OPTIONAL_DATA_FILES];
const DATA_FILE_RE = /^(\d+)\/(parades|rutes|route-shapes)\.json$/;
const SCHEMA_FILE_RE = /^schemas\/(\d+)\//;

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validatorCache = new Map();

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteInt(value, min = -Infinity) {
  return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value) && value >= min;
}

function parseArgs(argv) {
  let rootDir = process.cwd();
  let baseRef = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--base') {
      baseRef = argv[i + 1] ?? null;
      if (!baseRef) {
        throw new Error('--base requires a git ref argument');
      }
      i += 1;
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next) {
        throw new Error('--root requires a directory argument');
      }
      rootDir = next;
      i += 1;
    } else if (!arg.startsWith('-')) {
      rootDir = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return { rootDir: resolve(rootDir), baseRef };
}

function listVersionDirs(rootDir) {
  return readdirSync(rootDir)
    .filter((entry) => /^\d+$/.test(entry) && statSync(join(rootDir, entry)).isDirectory())
    .sort((a, b) => Number(a) - Number(b));
}

function getCompiledValidator(rootDir, schemaVersion, kind, filePath) {
  const schemaRelPath = join('schemas', String(schemaVersion), `${kind}.schema.json`);
  const cacheKey = `${rootDir}:${schemaRelPath}`;
  if (validatorCache.has(cacheKey)) {
    return { validate: validatorCache.get(cacheKey), schemaRelPath };
  }

  const schemaDir = join(rootDir, 'schemas', String(schemaVersion));
  if (!existsSync(schemaDir) || !statSync(schemaDir).isDirectory()) {
    return {
      error: `${filePath}: schema_version ${schemaVersion} has no schema folder at schemas/${schemaVersion}/`,
    };
  }

  const schemaAbsPath = join(rootDir, schemaRelPath);
  if (!existsSync(schemaAbsPath)) {
    return {
      error: `${filePath}: missing schema file ${schemaRelPath}`,
    };
  }

  let schema;
  try {
    schema = JSON.parse(readFileSync(schemaAbsPath, 'utf8'));
  } catch (err) {
    return {
      error: `${schemaRelPath}: failed to parse schema JSON (${err.message})`,
    };
  }

  try {
    const validate = ajv.compile(schema);
    validatorCache.set(cacheKey, validate);
    return { validate, schemaRelPath };
  } catch (err) {
    return {
      error: `${schemaRelPath}: failed to compile schema (${err.message})`,
    };
  }
}

function validateDataFile(rootDir, relPath) {
  const match = relPath.match(DATA_FILE_RE);
  if (!match) {
    return [`${relPath}: unexpected file path (expected <version>/(parades|rutes|route-shapes).json)`];
  }

  const expectedVersion = Number(match[1]);
  const kind = match[2];
  const absPath = join(rootDir, relPath);

  let data;
  try {
    data = JSON.parse(readFileSync(absPath, 'utf8'));
  } catch (err) {
    return [`${relPath}: failed to read/parse JSON (${err.message})`];
  }

  if (!isPlainObject(data)) {
    return [`${relPath}: root must be an object`];
  }

  const errors = [];

  if (!isFiniteInt(data.version, 1) || data.version !== expectedVersion) {
    errors.push(`${relPath}: version must match directory (${expectedVersion}), got ${JSON.stringify(data.version)}`);
  }

  if (!isFiniteInt(data.schema_version, 1)) {
    errors.push(`${relPath}: schema_version is missing or not an integer >= 1`);
    return errors;
  }

  const schemaResult = getCompiledValidator(rootDir, data.schema_version, kind, relPath);
  if (schemaResult.error) {
    errors.push(schemaResult.error);
    return errors;
  }

  const valid = schemaResult.validate(data);
  if (!valid) {
    for (const err of schemaResult.validate.errors ?? []) {
      const path = err.instancePath ? `${relPath}${err.instancePath}` : relPath;
      errors.push(`${path}: ${err.message}`);
    }
    return errors;
  }

  if (errors.length === 0) {
    console.log(`Validated ${relPath} against ${schemaResult.schemaRelPath}`);
  }
  return errors;
}

function getChangedTargets(rootDir, baseRef) {
  const output = execFileSync(
    'git',
    ['diff', '--name-only', '--diff-filter=ACMR', `${baseRef}...HEAD`],
    { cwd: rootDir, encoding: 'utf8' },
  );

  const changedPaths = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const targets = new Set();
  const changedSchemaVersions = new Set();

  for (const relPath of changedPaths) {
    if (DATA_FILE_RE.test(relPath)) {
      targets.add(relPath);
    }
    const schemaMatch = relPath.match(SCHEMA_FILE_RE);
    if (schemaMatch) {
      changedSchemaVersions.add(Number(schemaMatch[1]));
    }
  }

  if (changedSchemaVersions.size > 0) {
    for (const dir of listVersionDirs(rootDir)) {
      for (const file of ALL_DATA_FILES) {
        const relPath = `${dir}/${file}`;
        const absPath = join(rootDir, relPath);
        if (!existsSync(absPath)) continue;
        try {
          const parsed = JSON.parse(readFileSync(absPath, 'utf8'));
          if (changedSchemaVersions.has(parsed?.schema_version)) {
            targets.add(relPath);
          }
        } catch {
          targets.add(relPath);
        }
      }
    }
  }

  return [...targets].sort();
}

function main() {
  const { rootDir, baseRef } = parseArgs(process.argv.slice(2));
  let targetFiles;

  if (baseRef) {
    targetFiles = getChangedTargets(rootDir, baseRef);
    if (targetFiles.length === 0) {
      console.log(`No versioned data files or schemas changed since ${baseRef}; skipping validation.`);
      return;
    }
  } else {
    const versionDirs = listVersionDirs(rootDir);
    if (versionDirs.length === 0) {
      console.error(`No numeric version directories found in ${rootDir}`);
      process.exit(1);
    }
    targetFiles = versionDirs.flatMap((dir) => {
      const files = REQUIRED_DATA_FILES.map((file) => `${dir}/${file}`);
      for (const file of OPTIONAL_DATA_FILES) {
        const relPath = `${dir}/${file}`;
        if (existsSync(join(rootDir, relPath))) {
          files.push(relPath);
        }
      }
      return files;
    });
  }

  const allErrors = [];
  for (const relPath of targetFiles) {
    allErrors.push(...validateDataFile(rootDir, relPath));
  }

  if (allErrors.length > 0) {
    console.error('\nValidation failed:');
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`\nAll ${targetFiles.length} file(s) valid.`);
}

main();
