// C07 离线计数：任何联网尝试都记一行并抛错；正常退出时把总次数写到 C07_NET_EXIT_FILE。
// 只用于隔离夹具（--require 预加载），不进入生产路径。
const fs = require('fs')
let n = 0
function hit(kind) {
  n++
  try { fs.appendFileSync(process.env.C07_NET_COUNT_FILE, kind + '\n') } catch {}
  throw new Error('offline:' + kind)
}
try { require('net').Socket.prototype.connect = function () { return hit('net') } } catch {}
try { require('dns').lookup = function () { return hit('dns.lookup') } } catch {}
try { require('dns/promises').Resolver.prototype.resolve4 = async function () { return hit('dns.resolve4') } } catch {}
try { require('http').request = function () { return hit('http.request') } } catch {}
try { require('https').request = function () { return hit('https.request') } } catch {}
try { Object.defineProperty(global, 'fetch', { value: function () { return hit('fetch') }, configurable: true, writable: true }) } catch {}
process.on('exit', () => {
  try { fs.writeFileSync(process.env.C07_NET_EXIT_FILE, String(n)) } catch {}
})
