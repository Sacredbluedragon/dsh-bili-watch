// Capture lexical exports from the actual generated bundle, without a product-side API.
export function panelBundleExports(source,names,args={}) {
  if(!names.every(n=>/^[A-Za-z_$][\w$]*$/.test(n)))throw Error('invalid name')
  const mapping='{'+names.join(',')+'}'
  const start=source.indexOf('(() => {'),end=source.lastIndexOf('})();')
  const code=start>=0&&end>start&&!source.slice(end+5).trim()
    ?source.slice(0,start)+'return '+source.slice(start,end)+'\nreturn '+mapping+';\n'+source.slice(end)
    :source+'\nreturn '+mapping+';'
  const ports={window:{__ModuleLoader__:{load(){}}},...args}
  return new Function(...Object.keys(ports),code)(...Object.values(ports))
}
