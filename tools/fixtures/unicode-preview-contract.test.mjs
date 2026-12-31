import test from 'node:test'
import assert from 'node:assert/strict'
import {graphemePrefix} from '../../lib/grapheme-prefix.mjs'
import {fixtureDelivery} from './text-delivery-fixture-io.mjs'
import {heldTextId,presentHeld} from '../../lib/held-text.mjs'
import {fencedDisplay} from '../../lib/text-delivery.mjs'
const bv='BV1RT411H7K9'
for(const glyph of ['e\u0301','👩‍👩‍👧‍👦','🇨🇳','中','A']){
 test('BV preview keeps clusters within existing code-point limit: '+glyph,()=>{
  const s='起'+glyph+'末句',n=Array.from(glyph).length
  for(const [limit,expected] of [[1,'起'],[n,'起'],[n+1,'起'+glyph]]){
   assert.equal(graphemePrefix(s,limit),expected)
   const io=fixtureDelivery();io.printText(s,{head:limit},bv,'sub',2)
   assert.ok(io.store.logs.some(x=>x.trim()===fencedDisplay(expected,'sub',bv)))
   assert.equal(io.store.files['<TMP>/vid/sub-p2.txt'],s)
   const body=fencedDisplay(s,'sub',bv)+'\n', p={source:'subtitle',bv,part:2,form:'sub-wrapped',body}
   const id=heldTextId(p,body),view=presentHeld({...p,id},'/x.txt',[],2000,limit)
   assert.ok(view?.text.includes(fencedDisplay(expected,'sub',bv)));assert.ok(view.text.includes(id))
  }
 })
}
