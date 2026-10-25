import assert from 'node:assert/strict';
import test from 'node:test';
import { ProtocolDatabase } from '../protocol-indexeddb';
test('copied restore labels cannot open a database, acquire a lease or change a fence',async()=>{
 let opens=0;const db=new ProtocolDatabase(new Uint8Array(32),()=>{},()=>{});const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
 Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open(){opens++;throw Error('Unexpected source write');}}});
 try{await assert.rejects(db.restoreReleasedFromNativeBackup({type:'native-settlement-restore'},new AbortController().signal));assert.equal(opens,0);await db.drain();}
 finally{db.close();if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else Reflect.deleteProperty(globalThis,'indexedDB');}
});

test('readonly restart labels cannot open the released child or revive an import reference',async()=>{
 let opens=0;const db=new ProtocolDatabase(new Uint8Array(32),()=>{},()=>{}),previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open(){opens++;throw Error('Unexpected source read');}}});
 try{await assert.rejects(db.verifyReleasedFromRestart({type:'native-settlement-restart'}));assert.equal(opens,0);}
 finally{db.close();if(previous)Object.defineProperty(globalThis,'indexedDB',previous);else Reflect.deleteProperty(globalThis,'indexedDB');}
});
