import assert from 'node:assert/strict'
import test from 'node:test'
import { linkedPage, selectedPage } from '../../lib/video-page.mjs'
const id = 'BV1Sol9B3pV4', base = 'https://www.bilibili.com/video/' + id
test('only the selected video page can supply a single positive canonical p', () => {
  for (const u of [base+'?p=4&t=11',base+'/?t=0&p=4#p=1',base+'?x=1&%70=%34']) assert.equal(linkedPage(u,id),4)
  assert.equal(linkedPage('https://m.bilibili.com/video/av123?p=4','av123'),4)
  for (const u of [id+' p=4',base,base+'#p=4',base+'?x=%26p%3D4',base+'?p=4&p=4',base+'?p=2&%70=3',
    base+'?p=0', base+'?p=-1',base+'?p=2.0',base+'?p=01',base+'?p=1e1',base+'?p=9007199254740992',
    base.replace('www.bilibili.com','third.invalid')+'?p=4',base.replace('www.', 'bad.invalid@www.')+'?p=4',
    base+'/../'+id+'?p=2','https://b23.tv/abc?p=4','file:///'+id+'?p=4']) assert.equal(linkedPage(u,id),undefined,u)
  assert.equal(linkedPage(base+'?p=4',id.replace('S','s')),undefined)
})
test('explicit 1 is not the default; invalid explicit inputs are not replaced by a URL hint', () => {
  assert.equal(selectedPage(undefined,undefined),1); assert.equal(selectedPage(undefined,4),4)
  assert.equal(selectedPage('1',4),1); assert.equal(selectedPage('2',4),2)
  assert.equal(selectedPage('0',4),0); assert(Number.isNaN(selectedPage('NaN',4)))
})
