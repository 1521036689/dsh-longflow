import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const observations = new WeakMap();
const sources = new WeakMap();
const nativeParsers = new WeakMap();
const ACQUIRE_SIGNATURE = '9efb585d3f2a992f3821a31c43d6827c2e1454e816b660a059399f5d988edca9';
const ZOD_LAZY_PARSE_GETTER = 'ce1be4c822591c5a49be84096249a4e34a3cd2a09ae9444c69647a88230ddcf9';
const signature = fn => createHash('sha256').update(Function.prototype.toString.call(fn)).digest('hex');

function inactive(reason) {
  return {
    status: () => ({ active: false, captured: 0, reason }),
    dispose() {},
  };
}

// 只读取数据描述符；观察来源不能额外触发插件定义中的 getter。
function propertyRecord(object, key) {
  for (let current = object; current != null; current = Object.getPrototypeOf(current)) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);
    if (!descriptor) continue;
    return { owner: current, ...descriptor };
  }
  throw new Error('来源属性不存在');
}

function dataValue(object, key) {
  const record = propertyRecord(object, key);
  if (!Object.hasOwn(record, 'value')) throw new Error('来源属性不是数据属性');
  return record.value;
}

// 原生 Zod 的 parse 是 accessor；比较描述符，不为取证主动调用 getter。
export function schemaParseMatches(schema, saved) {
  try {
    const current = propertyRecord(schema, 'parse');
    return current.owner === saved.owner && current.value === saved.value
      && current.get === saved.get && current.set === saved.set
      && current.writable === saved.writable && current.enumerable === saved.enumerable
      && current.configurable === saved.configurable;
  } catch { return false; }
}

/** 通过宿主实际 Zod 原型验证并完成原生懒绑定；不会调用用户自定义 accessor。 */
export async function prepareNativeOutlineParser(definition, outlinePackageJson) {
  try {
    const schema = dataValue(definition, 'stateSchema');
    const known = nativeParsers.get(schema);
    if (known) return schemaParseMatches(schema, known);
    const outlinePackage = JSON.parse(await (await import('node:fs/promises')).readFile(outlinePackageJson, 'utf8'));
    const zodDependency = outlinePackage.dependencies?.zod;
    if (typeof zodDependency !== 'string') return false;
    const require = createRequire(outlinePackageJson);
    const packagePath = require.resolve('zod/package.json');
    const packageRecord = JSON.parse(await (await import('node:fs/promises')).readFile(packagePath, 'utf8'));
    if (packageRecord.version !== zodDependency) return false;
    const esmEntry = packageRecord.exports?.['.']?.import;
    if (typeof esmEntry !== 'string') return false;
    const zod = await import(pathToFileURL(path.resolve(path.dirname(packagePath), esmEntry)));
    if (Object.getPrototypeOf(schema) !== zod.ZodObject.prototype) return false;
    const original = Object.getOwnPropertyDescriptor(zod.ZodObject.prototype, 'parse');
    const current = propertyRecord(schema, 'parse');
    if (current.owner !== zod.ZodObject.prototype || current.get !== original?.get
      || typeof original?.get !== 'function' || signature(original.get) !== ZOD_LAZY_PARSE_GETTER) return false;
    Reflect.apply(original.get, schema, []);
    const bound = propertyRecord(schema, 'parse');
    if (bound.owner !== schema || !Object.hasOwn(bound, 'value') || typeof bound.value !== 'function'
      || bound.value.name !== 'bound _parse' || bound.value.length !== 2
      || bound.writable !== true || bound.enumerable !== true || bound.configurable !== true) return false;
    nativeParsers.set(schema, Object.freeze(bound));
    return true;
  } catch { return false; }
}

export function hasNativeOutlineParser(schema) {
  const saved = nativeParsers.get(schema);
  return Boolean(saved && schemaParseMatches(schema, saved));
}

export function sourcePropertiesMatch(definition, saved) {
  try {
    return dataValue(definition, 'init') === saved.init && dataValue(definition, 'apply') === saved.apply
      && dataValue(definition, 'stateSchema') === saved.stateSchema
      && dataValue(definition, 'stateVersion') === saved.stateVersion;
  } catch { return false; }
}

/** 仅观察 turnOutline 的真实新登记；同键共享保留首次登记的来源。 */
export function observeOutlineRegistrations(registry) {
  if (!registry || !(registry.registrations instanceof Map) || typeof registry.acquire !== 'function') {
    return inactive('sessionProjections.acquire 不可用');
  }

  const existing = observations.get(registry);
  if (existing?.active) {
    existing.refs++;
    return lease(existing);
  }

  const original = registry.acquire;
  if (signature(original) !== ACQUIRE_SIGNATURE) return inactive('acquire 实现已变化，无法验证实际输入来源');
  const descriptor = Object.getOwnPropertyDescriptor(registry, 'acquire');
  const token = { active: true };
  const record = { registry, original, descriptor, token, active: false, refs: 1, captured: 0, wrapped: undefined };
  const wrapped = function(definition, ...args) {
    let key; let registrations; let previous; let inputSnapshot;
    try {
      key = dataValue(definition, 'key');
      if (key !== 'turnOutline') return original.call(this, definition, ...args);
      registrations = this.registrations;
      previous = registrations?.get(key);
      if (previous && previous.refs > 0) return original.call(this, definition, ...args);
      const stateSchema = dataValue(definition, 'stateSchema');
      const trustedParser = nativeParsers.has(stateSchema) && hasNativeOutlineParser(stateSchema);
      if (!trustedParser) return original.call(this, definition, ...args);
      inputSnapshot = {
        input: definition, token,
        init: dataValue(definition, 'init'),
        apply: dataValue(definition, 'apply'),
        stateSchema,
        stateSchemaParse: propertyRecord(stateSchema, 'parse'),
        stateVersion: dataValue(definition, 'stateVersion'),
      };
    } catch { return original.call(this, definition, ...args); }
    const capture = () => {
      if (!token.active) return;
      try {
        const registration = registrations?.get(key);
        if (registration && registration !== previous && registration.refs > 0 && registration.def) {
          sources.set(registration.def, {
            ...inputSnapshot,
            registeredInit: dataValue(registration.def, 'init'),
            registeredApply: dataValue(registration.def, 'apply'),
            registeredSchema: dataValue(registration.def, 'stateSchema'),
            registeredStateVersion: dataValue(registration.def, 'stateVersion'),
          });
          record.captured++;
        }
      } catch { /* 取证失败只取消认证，继续原生 acquire。 */ }
    };
    if (typeof args[0] === 'function') {
      const onEffect = args[0];
      return original.call(this, definition, function(...effects) {
        capture();
        return onEffect.apply(this, effects);
      }, ...args.slice(1));
    }
    return original.call(this, definition, ...args);
  };
  record.wrapped = wrapped;

  try {
    Object.defineProperty(registry, 'acquire', { configurable: true, enumerable: descriptor?.enumerable ?? false, writable: true, value: wrapped });
    record.active = true;
    observations.set(registry, record);
  } catch (error) {
    token.active = false;
    return inactive('acquire 已锁定：' + String(error.message));
  }
  return lease(record);
}

function lease(record) {
  let disposed = false;
  return {
    status: () => ({ active: record.active && record.token.active, captured: record.captured, reason: null }),
    dispose() {
      if (disposed) return;
      disposed = true;
      if (--record.refs > 0) return;
      record.token.active = false;
      record.active = false;
      if (record.registry.acquire === record.wrapped) {
        if (record.descriptor) Object.defineProperty(record.registry, 'acquire', record.descriptor);
        else delete record.registry.acquire;
      }
      if (observations.get(record.registry) === record) observations.delete(record.registry);
    },
  };
}

/** Return an input definition only while its owning observer remains active. */
export function sourceDefinitionFor(registeredDefinition) {
  return sourceRecordFor(registeredDefinition)?.input;
}

export function sourceRecordFor(registeredDefinition) {
  const record = registeredDefinition && sources.get(registeredDefinition);
  return record?.token.active ? record : undefined;
}
