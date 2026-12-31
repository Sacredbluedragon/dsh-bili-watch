import {test} from 'node:test';
import assert from 'node:assert/strict';
import {rankRecentSearch} from '../../lib/recent-search.mjs';
const now = 1900000000, sec = 86400;
const row = (bvid, pubdate, play) => Object.freeze({bvid,pubdate,play});
test('rolling search includes both boundaries, rejects unsupported dates before identifying videos', () => {
 const latest=row('x',now,1), edge=row('y',String(now-sec),0);
 const rows=Object.freeze([row('x',now+1,200),row('old',now-sec-1,91),row('x',null,9),edge,latest,row('',now,3)]);
 assert.deepEqual(rankRecentSearch(rows,1,now),[latest,edge]);
});
test('distinct eligible videos, first eligible snapshot wins; unknown ranks below zero; ties keep input order',()=>{
 const a=row('a',now,'7'), b=row('b',now,0), c=row('c',now,7), d=row('d',now,null), e=row('e',now,'');
 assert.deepEqual(rankRecentSearch([d,e,b,a,c,row('b',now,55)],1,now),[a,c,b,d,e]);
});