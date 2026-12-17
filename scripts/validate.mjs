#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
const DATA_FILE_RE = /^(\d+)\/(parades|rutes)\.json$/;
const SCHEMA_FILE_RE = /^schemas\/(\d+)\//;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteInt(value, min = -Infinity) {
  return typeof value === 'number' && Number.isInteger(value) && Number.isFinite(value) && value >= min;
}

function isFiniteNum(value, min = -Infinity, max = Infinity) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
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

function loadSchemaForFile(rootDir, schemaVersion, kind, filePath) {
  const schemaDir = join(rootDir, 'schemas', String(schemaVersion));
  if (!existsSync(schemaDir) || !statSync(schemaDir).isDirectory()) {
    return {
      error: `${filePath}: schema_version ${schemaVersion} has no schema folder at schemas/${schemaVersion}/`,
    };
  }

  const schemaRelPath = join('schemas', String(schemaVersion), `${kind}.schema.json`);
  const schemaAbsPath = join(rootDir, schemaRelPath);
  if (!existsSync(schemaAbsPath)) {
    return {
      error: `${filePath}: missing schema file ${schemaRelPath}`,
    };
  }

  try {
    const schema = JSON.parse(readFileSync(schemaAbsPath, 'utf8'));
    const expectedConst = schema?.properties?.schema_version?.const;
    if (expectedConst !== undefined && expectedConst !== schemaVersion) {
      return {
        error: `${schemaRelPath}: schema_version const (${expectedConst}) does not match folder (${schemaVersion})`,
      };
    }
    return { schema, schemaRelPath };
  } catch (err) {
    return {
      error: `${schemaRelPath}: failed to parse schema JSON (${err.message})`,
    };
  }
}

function validateParadesV1(data, expectedVersion, filePath) {
  const errors = [];

  if (!isFiniteInt(data.version, 1) || data.version !== expectedVersion) {
    errors.push(`${filePath}: version must be integer ${expectedVersion}, got ${JSON.stringify(data.version)}`);
  }

  if (!Array.isArray(data.stops)) {
    errors.push(`${filePath}: stops must be an array`);
    return errors;
  }

  const seenIds = new Set();
  data.stops.forEach((stop, index) => {
    const prefix = `${filePath}: stops[${index}]`;
    if (!isPlainObject(stop)) {
      errors.push(`${prefix} must be an object`);
      return;
    }
    if (!isFiniteInt(stop.id, 1)) {
      errors.push(`${prefix}.id must be an integer >= 1`);
    } else if (seenIds.has(stop.id)) {
      errors.push(`${prefix}.id (${stop.id}) is duplicated`);
    } else {
      seenIds.add(stop.id);
    }
    if (!isNonEmptyString(stop.name)) {
      errors.push(`${prefix}.name must be a non-empty string`);
    }
    if (!isFiniteNum(stop.latitude, -90, 90)) {
      errors.push(`${prefix}.latitude must be a finite number in [-90, 90]`);
    }
    if (!isFiniteNum(stop.longitude, -180, 180)) {
      errors.push(`${prefix}.longitude must be a finite number in [-180, 180]`);
    }
  });

  return errors;
}

function validateVariant(variant, prefix, errors) {
  if (!isPlainObject(variant)) {
    errors.push(`${prefix} must be an object`);
    return;
  }
  if (!isNonEmptyString(variant.id)) {
    errors.push(`${prefix}.id must be a non-empty string`);
  }
  if (!isNonEmptyString(variant.name)) {
    errors.push(`${prefix}.name must be a non-empty string`);
  }
  if (!Array.isArray(variant.stop_ids) || variant.stop_ids.length === 0) {
    errors.push(`${prefix}.stop_ids must be a non-empty array of integers`);
  } else {
    variant.stop_ids.forEach((id, i) => {
      if (!isFiniteInt(id, 1)) {
        errors.push(`${prefix}.stop_ids[${i}] must be an integer >= 1`);
      }
    });
  }

  if (!Array.isArray(variant.branches)) {
    errors.push(`${prefix}.branches must be an array`);
  } else {
    variant.branches.forEach((branch, bi) => {
      const bPrefix = `${prefix}.branches[${bi}]`;
      if (!isPlainObject(branch)) {
        errors.push(`${bPrefix} must be an object`);
        return;
      }
      if (!isFiniteInt(branch.from_stop_id, 1)) {
        errors.push(`${bPrefix}.from_stop_id must be an integer >= 1`);
      }
      if (!isFiniteInt(branch.merge_stop_id, 1)) {
        errors.push(`${bPrefix}.merge_stop_id must be an integer >= 1`);
      }
      if (!Array.isArray(branch.options) || branch.options.length !== 2) {
        errors.push(`${bPrefix}.options must be an array of length 2`);
      } else {
        branch.options.forEach((opt, oi) => {
          if (!Array.isArray(opt)) {
            errors.push(`${bPrefix}.options[${oi}] must be an array`);
          } else {
            opt.forEach((id, si) => {
              if (!isFiniteInt(id, 1)) {
                errors.push(`${bPrefix}.options[${oi}][${si}] must be an integer >= 1`);
              }
            });
          }
        });
      }
    });
  }
}

function validateRutesV1(data, expectedVersion, filePath) {
  const errors = [];

  if (!isFiniteInt(data.version, 1) || data.version !== expectedVersion) {
    errors.push(`${filePath}: version must be integer ${expectedVersion}, got ${JSON.stringify(data.version)}`);
  }

  if (data.service_date !== undefined && !isNonEmptyString(data.service_date)) {
    errors.push(`${filePath}: service_date must be a non-empty string when present`);
  }

  if (data.data_source !== undefined && !isNonEmptyString(data.data_source)) {
    errors.push(`${filePath}: data_source must be a non-empty string when present`);
  }

  if (!Array.isArray(data.routes) || data.routes.length === 0) {
    errors.push(`${filePath}: routes must be a non-empty array`);
    return errors;
  }

  data.routes.forEach((route, index) => {
    const prefix = `${filePath}: routes[${index}]`;
    if (!isPlainObject(route)) {
      errors.push(`${prefix} must be an object`);
      return;
    }

    if (!isNonEmptyString(route.line)) {
      errors.push(`${prefix}.line must be a non-empty string`);
    }
    if (!isFiniteInt(route.operator_id, 1)) {
      errors.push(`${prefix}.operator_id must be an integer >= 1`);
    }
    if (typeof route.color !== 'string' || !HEX_COLOR_RE.test(route.color)) {
      errors.push(`${prefix}.color must be a 6-digit hex color`);
    }
    if (typeof route.text_color !== 'string' || !HEX_COLOR_RE.test(route.text_color)) {
      errors.push(`${prefix}.text_color must be a 6-digit hex color`);
    }
    if (!isNonEmptyString(route.name)) {
      errors.push(`${prefix}.name must be a non-empty string`);
    }
    if (!isNonEmptyString(route.source)) {
      errors.push(`${prefix}.source must be a non-empty string`);
    }

    if (!isPlainObject(route.map)) {
      errors.push(`${prefix}.map must be an object`);
      return;
    }

    const hasVariants = 'variants' in route.map;
    if (expectedVersion >= 2 || hasVariants) {
      if (!Array.isArray(route.map.variants) || route.map.variants.length === 0) {
        errors.push(`${prefix}.map.variants must be a non-empty array`);
      } else {
        route.map.variants.forEach((variant, vi) => {
          validateVariant(variant, `${prefix}.map.variants[${vi}]`, errors);
        });
      }
    } else {
      if (!Array.isArray(route.map.stop_ids) || route.map.stop_ids.length === 0) {
        errors.push(`${prefix}.map.stop_ids must be a non-empty array`);
      } else {
        route.map.stop_ids.forEach((id, si) => {
          if (!isFiniteInt(id, 1)) {
            errors.push(`${prefix}.map.stop_ids[${si}] must be an integer >= 1`);
          }
        });
      }
      if (!Array.isArray(route.map.connections)) {
        errors.push(`${prefix}.map.connections must be an array`);
      } else {
        route.map.connections.forEach((conn, ci) => {
          const cPrefix = `${prefix}.map.connections[${ci}]`;
          if (!isPlainObject(conn)) {
            errors.push(`${cPrefix} must be an object`);
            return;
          }
          if (!Array.isArray(conn.stop_ids) || !conn.stop_ids.every((id) => isFiniteInt(id, 1))) {
            errors.push(`${cPrefix}.stop_ids must be an array of integers >= 1`);
          }
          if (typeof conn.closed !== 'boolean') {
            errors.push(`${cPrefix}.closed must be a boolean`);
          }
        });
      }
    }
  });

  return errors;
}

const VALIDATORS = {
  1: {
    parades: validateParadesV1,
    rutes: validateRutesV1,
  },
};

function validateDataFile(rootDir, relPath) {
  const match = relPath.match(DATA_FILE_RE);
  if (!match) {
    return [`${relPath}: unexpected file path (expected <version>/(parades|rutes).json)`];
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

  if (!isFiniteInt(data.schema_version, 1)) {
    return [`${relPath}: schema_version is missing or not an integer >= 1`];
  }

  const schemaVersion = data.schema_version;
  const schemaResult = loadSchemaForFile(rootDir, schemaVersion, kind, relPath);
  if (schemaResult.error) {
    return [schemaResult.error];
  }

  const validator = VALIDATORS[schemaVersion]?.[kind];
  if (!validator) {
    return [`${relPath}: no validator registered for schema_version ${schemaVersion} (${kind})`];
  }

  const errors = validator(data, expectedVersion, relPath);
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
      for (const file of ['parades.json', 'rutes.json']) {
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
    targetFiles = versionDirs.flatMap((dir) => [`${dir}/parades.json`, `${dir}/rutes.json`]);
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
