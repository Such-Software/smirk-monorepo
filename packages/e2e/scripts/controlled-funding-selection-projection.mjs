/** Synthetic joined-proof data projection. Never imported by a live funding owner. */
import {createHash} from 'node:crypto';
import ts from 'typescript';
const hash=value=>createHash('sha256').update(value).digest('hex');
const names=['controlledBrowserFundingSelection','controlledBrowserFundingSelectionSet','controlledBrowserFundingWowLedgerSelection'];
function literal(node,depth=0,state={nodes:0}){
 if(++state.nodes>4096||depth>32)return false;
 if([ts.SyntaxKind.NullKeyword,ts.SyntaxKind.TrueKeyword,ts.SyntaxKind.FalseKeyword].includes(node.kind)||ts.isStringLiteral(node)||ts.isNumericLiteral(node))return true;
 if(ts.isCallExpression(node)&&ts.isPropertyAccessExpression(node.expression)&&ts.isIdentifier(node.expression.expression)
  &&node.expression.expression.text==='Object'&&node.expression.name.text==='freeze'&&node.arguments.length===1)return literal(node.arguments[0],depth+1,state);
 if(ts.isArrayLiteralExpression(node))return node.elements.length<=16&&node.elements.every(value=>literal(value,depth+1,state));
 if(!ts.isObjectLiteralExpression(node)||node.properties.length>128)return false;
 const keys=new Set();return node.properties.every(property=>{if(!ts.isPropertyAssignment(property)||!(ts.isIdentifier(property.name)||ts.isStringLiteral(property.name)))return false;
  const key=property.name.text;if(key==='__proto__'||keys.has(key))return false;keys.add(key);return literal(property.initializer,depth+1,state);});
}
export function projectControlledFundingSelections(source,path,selection,ledger){
 const tree=ts.createSourceFile(path,source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TS),found=new Map();
 for(const statement of tree.statements){if(!ts.isVariableStatement(statement))continue;for(const declaration of statement.declarationList.declarations){
  if(!ts.isIdentifier(declaration.name)||!names.includes(declaration.name.text))continue;
  if(found.has(declaration.name.text)||!statement.modifiers?.some(value=>value.kind===ts.SyntaxKind.ExportKeyword)
   ||!(statement.declarationList.flags&ts.NodeFlags.Const)||!declaration.initializer||!literal(declaration.initializer))throw Error('Synthetic funding selection requires one exported literal-data initializer.');
  found.set(declaration.name.text,declaration.initializer);
 }}
 if(found.size!==names.length)throw Error('Synthetic funding selection initializer is missing.');
 const values={controlledBrowserFundingSelection:'Object.freeze('+JSON.stringify(selection)+')',controlledBrowserFundingSelectionSet:'null',controlledBrowserFundingWowLedgerSelection:'Object.freeze('+JSON.stringify(ledger)+')'};
 let projected=source;for(const[name,node]of [...found].sort((a,b)=>b[1].getStart(tree)-a[1].getStart(tree)))projected=projected.slice(0,node.getStart(tree))+values[name]+projected.slice(node.end);
 return{source:projected,originalSha256:hash(source),projectedSha256:hash(projected),recipe:'fictional-controlled-funding-three-data-initializers-v1'};
}
