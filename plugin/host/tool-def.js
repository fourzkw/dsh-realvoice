let defineToolPromise

/**
 * Prefer the host's official defineTool. If a stripped-down profile cannot
 * resolve @deepseek-ai/dsh-tools, compile the same authoring DSL locally so the
 * plugin can still register its tools and the Node test suite can load it.
 */
export function loadDefineTool() {
  if (!defineToolPromise) {
    defineToolPromise = import('@deepseek-ai/dsh-tools')
      .then((module) => {
        if (typeof module?.defineTool === 'function') return module.defineTool
        return defineToolFallback
      })
      .catch(() => defineToolFallback)
  }
  return defineToolPromise
}

export function defineToolFallback(options) {
  if (!options || typeof options !== 'object') throw new Error('defineTool(options) requires an object')
  if (typeof options.name !== 'string' || options.name === '') throw new Error('defineTool requires a name')
  if (typeof options.execute !== 'function') throw new Error(`defineTool(${options.name}) requires execute`)
  if (!options.output || typeof options.output.render !== 'function') {
    throw new Error(`defineTool(${options.name}) requires output.render`)
  }
  const parameters = propertyMapToJsonSchema(options.parameters, `defineTool(${options.name}).parameters`)
  const outputSchema = valueSpecToJsonSchema(options.output.schema, `defineTool(${options.name}).output.schema`)
  return {
    name: options.name,
    description: options.description || '',
    parameters,
    output: {
      schema: outputSchema,
      render: options.output.render,
    },
    ...(options.deferLoading === true ? { deferLoading: true } : {}),
    execute: options.execute,
  }
}

function propertyMapToJsonSchema(spec, path) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new Error(`${path} must be a property map`)
  }
  const properties = {}
  const required = []
  for (const [name, value] of Object.entries(spec)) {
    const compiled = compileValue(value, path, true)
    properties[name] = compiled.schema
    if (compiled.required) required.push(name)
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
  }
}

function valueSpecToJsonSchema(spec, path) {
  return compileValue(spec, path, false).schema
}

function compileValue(input, path, allowRequired) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error(`${path} must be a schema object`)
  }
  const schema = {}
  copyAnnotations(input, schema)
  const required = allowRequired && input.required === true
  if (input.type === 'object') {
    if (typeof input.additionalProperties !== 'boolean') {
      throw new Error(`${path}.additionalProperties must be true or false`)
    }
    schema.type = 'object'
    schema.additionalProperties = input.additionalProperties
    if (input.properties !== undefined) {
      const compiled = propertyMapToJsonSchema(input.properties, `${path}.properties`)
      schema.properties = compiled.properties
      if (compiled.required) schema.required = compiled.required
    }
    return { schema, required }
  }
  if (input.type === 'array') {
    schema.type = 'array'
    if (input.items !== undefined) schema.items = compileValue(input.items, `${path}.items`, false).schema
    return { schema, required }
  }
  if (input.type === 'json') return { schema, required }
  if (!['string', 'number', 'integer', 'boolean', 'null'].includes(input.type)) {
    throw new Error(`${path}.type is not supported: ${String(input.type)}`)
  }
  schema.type = input.type
  if (Array.isArray(input.enum) && input.enum.length > 0) schema.enum = [...input.enum]
  if (Object.hasOwn(input, 'const')) schema.const = input.const
  return { schema, required }
}

function copyAnnotations(input, output) {
  for (const key of ['description', 'title', 'default', 'examples']) {
    if (Object.hasOwn(input, key)) output[key] = input[key]
  }
}
