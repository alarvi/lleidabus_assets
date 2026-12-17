#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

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

function validateParades(data, expectedVersion, filePath) {
  const errors = [];

  if (!isPlainObject(data)) {
    return [`${filePath}: root must be an object`];
  }

  if (!isFiniteInt(data.version, 1) || data.version !== expectedVersion) {
    errors.push(`${filePath}: version must be integer ${expectedVersion}, got ${JSON.stringify(data.version)}`);
  }

  if (!isFiniteInt(data.schema_version, 1)) {
    errors.push(`${filePath}: schema_version must be an integer >= 1`);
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

function validateRutes(data, expectedVersion, filePath) {
  const errors = [];

  if (!isPlainObject(data)) {
    return [`${filePath}: root must be an object`];
  }

  if (!isFiniteInt(data.version, 1) || data.version !== expectedVersion) {
    errors.push(`${filePath}: version must be integer ${expectedVersion}, got ${JSON.stringify(data.version)}`);
  }

  if (!isFiniteInt(data.schema_version, 1)) {
    errors.push(`${filePath}: schema_version must be an integer >= 1`);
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

function main() {
  const rootDir = resolve(process.argv[2] ?? process.cwd());
  const versionDirs = readdirSync(rootDir)
    .filter((entry) => /^\d+$/.test(entry) && statSync(join(rootDir, entry)).isDirectory())
    .sort((a, b) => Number(a) - Number(b));

  if (versionDirs.length === 0) {
    console.error(`No numeric version directories found in ${rootDir}`);
    process.exit(1);
  }

  const allErrors = [];

  for (const dir of versionDirs) {
    const version = Number(dir);
    const paradesPath = join(dir, 'parades.json');
    const rutesPath = join(dir, 'rutes.json');

    let paradesData;
    try {
      paradesData = JSON.parse(readFileSync(join(rootDir, paradesPath), 'utf8'));
    } catch (err) {
      allErrors.push(`${paradesPath}: failed to read/parse JSON (${err.message})`);
    }

    let rutesData;
    try {
      rutesData = JSON.parse(readFileSync(join(rootDir, rutesPath), 'utf8'));
    } catch (err) {
      allErrors.push(`${rutesPath}: failed to read/parse JSON (${err.message})`);
    }

    if (paradesData !== undefined) {
      allErrors.push(...validateParades(paradesData, version, paradesPath));
    }
    if (rutesData !== undefined) {
      allErrors.push(...validateRutes(rutesData, version, rutesPath));
    }

    console.log(`Validated version ${dir}: ${paradesPath}, ${rutesPath}`);
  }

  if (allErrors.length > 0) {
    console.error('\nValidation failed:');
    for (const err of allErrors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`\nAll ${versionDirs.length} version(s) valid.`);
}

main();
