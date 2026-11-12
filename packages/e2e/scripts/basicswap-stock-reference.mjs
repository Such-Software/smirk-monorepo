/** Exact public stock reference data; this does not grant financial authority. */
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

export const STOCK_REFERENCE_SHA256='667d068dee6a69ac29bcb38859779bb0f7a63bfdbd06d70df491edee0de96100';
const raw=readFileSync(new URL('../../../scripts/basicswap-stock-reference.json',import.meta.url));
if(createHash('sha256').update(raw).digest('hex')!==STOCK_REFERENCE_SHA256)throw Error('Stock reference source changed');
const source=JSON.parse(raw);
if(source.schema!==1)throw Error('Stock reference schema changed');
const freeze=value=>{if(value&&typeof value==='object'){for(const item of Object.values(value))freeze(item);Object.freeze(value);}return value;};
export const STOCK_REFERENCE=freeze(source.references);

/** A modern live lane stays closed until its reviewed DB and configuration are present. */
export function requireStockReference(id){
 const row=STOCK_REFERENCE[id];
 if(!row||!row.dbSchema||!row.configuration)throw Error('Stock reference evidence unavailable');
 return row;
}
