export function cacheActionBody(source, name, wrapper, args) {
  const declaration = `const ${name} = () => ${wrapper}(${args}, async (`
  const at = source.indexOf(declaration)
  if (at < 0) return ''
  const open = source.indexOf('=> {', at + declaration.length)
  const end = source.indexOf('\n      })', open)
  return open >= 0 && end > open ? source.slice(open + 4, end) : ''
}

export function fullClearBody(source) {
  return cacheActionBody(source, 'doClearAll', 'runCacheAction', "'clear'")
}
