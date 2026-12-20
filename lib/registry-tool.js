/**
 * 把书柜的作者侧工具规格转成工具注册表接收的 JSON Schema 工具。
 * DSH 的自带 defineTool 在桌面进程里不保证能被第三方插件解析；不能为了取它
 * 去依赖另一个插件的 node_modules。这里只实现书柜用到的字符串/布尔属性子集，
 * 输出与真实 @deepseek-ai/dsh-tools defineTool 的注册结构一致，并做同等的入参校验。
 */
const SUPPORTED_TYPES = new Set(['string', 'boolean', 'number', 'integer']);

function argsError(message) {
  const error = new Error(`invalid arguments: ${message}`);
  error.name = 'ToolArgsError';
  error.code = 'INVALID_ARGS';
  return error;
}

function compileProperty(name, definition) {
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    throw new TypeError(`defineTool(bookcase): 参数 ${name} 缺少类型定义`);
  }
  if (!SUPPORTED_TYPES.has(definition.type)) throw new TypeError(`defineTool(bookcase): 参数 ${name} 用了不支持的类型 ${String(definition.type)}`);
  const property = { type: definition.type };
  if (definition.description !== undefined) {
    if (typeof definition.description !== 'string') throw new TypeError(`defineTool(bookcase): 参数 ${name} 的说明必须是字符串`);
    property.description = definition.description;
  }
  if (definition.enum !== undefined) {
    if (definition.type !== 'string' || !Array.isArray(definition.enum) || !definition.enum.length || definition.enum.some(value => typeof value !== 'string')) {
      throw new TypeError(`defineTool(bookcase): 参数 ${name} 的 enum 必须是非空字符串数组`);
    }
    property.enum = [...definition.enum];
  }
  return property;
}

function typeMatches(type, value) {
  if (type === 'string') return typeof value === 'string';
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return Number.isInteger(value);
  return false;
}

/** 返回一个新的、注册表可直接接收的工具定义；不改传入的作者侧规格。 */
export function toRegistryTool(spec) {
  if (!spec || typeof spec.name !== 'string' || typeof spec.description !== 'string' || typeof spec.execute !== 'function') {
    throw new TypeError('defineTool: 需要 name、description 和 execute');
  }
  if (!spec.parameters || typeof spec.parameters !== 'object' || Array.isArray(spec.parameters)) {
    throw new TypeError('defineTool(bookcase): parameters 必须是作者侧属性表');
  }
  if (spec.parameters.type === 'object' || Object.hasOwn(spec.parameters, 'properties')) {
    throw new TypeError('defineTool(bookcase): 收到的是已经成形的 JSON Schema，不是作者侧属性表');
  }
  const properties = {};
  for (const [name, definition] of Object.entries(spec.parameters)) properties[name] = compileProperty(name, definition);
  if (spec.output?.schema?.type !== 'string' || typeof spec.output?.render !== 'function') {
    throw new TypeError('defineTool(bookcase): output 需要 string schema 和 render');
  }
  const parameters = { type: 'object', properties };

  function validate(args) {
    if (args === null || typeof args !== 'object' || Array.isArray(args)) throw argsError('expected object at root');
    for (const [name, definition] of Object.entries(spec.parameters)) {
      if (!Object.hasOwn(args, name)) continue;
      const value = args[name];
      if (value === undefined) continue;
      if (!typeMatches(definition.type, value)) throw argsError(`expected ${definition.type} at /${name}`);
      if (definition.enum && !definition.enum.includes(value)) throw argsError(`expected one of ${definition.enum.join(', ')} at /${name}`);
    }
  }

  return {
    name: spec.name,
    description: spec.description,
    parameters,
    output: { schema: { type: 'string' }, render: (args, value) => spec.output.render(args, value) },
    async execute(args, exec) {
      validate(args);
      return spec.execute(args, exec);
    },
  };
}
