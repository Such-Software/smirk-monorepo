/** Test-builder data boundary only. Never evaluates source or grants application authority. */
export function assertSyntheticLiteralInitializer(ts,tree,node,allowRecord=false){
 const fail=()=>{throw new Error('Synthetic fixture requires one exported constant with literal data.');};
 if(!node)return fail();
 const declaration=node.parent,list=declaration?.parent,statement=list?.parent;
 if(!ts.isVariableDeclaration(declaration)||!ts.isVariableDeclarationList(list)||!(list.flags&ts.NodeFlags.Const)
  ||!ts.isVariableStatement(statement)||statement.parent!==tree||!statement.modifiers?.some(value=>value.kind===ts.SyntaxKind.ExportKeyword))return fail();
 const boolean=node.kind===ts.SyntaxKind.FalseKeyword||node.kind===ts.SyntaxKind.TrueKeyword;
 if(!allowRecord){if(!boolean)return fail();return;}
 if(!boolean&&node.kind!==ts.SyntaxKind.NullKeyword&&!ts.isObjectLiteralExpression(node))return fail();
 let nodes=0;
 const literal=(value,depth=0)=>{
  if(++nodes>4096||depth>32)return false;
  if([ts.SyntaxKind.NullKeyword,ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.TrueKeyword].includes(value.kind)||ts.isStringLiteral(value)||ts.isNumericLiteral(value))return true;
  if(ts.isArrayLiteralExpression(value))return value.elements.every(entry=>literal(entry,depth+1));
  if(!ts.isObjectLiteralExpression(value))return false;
  const keys=new Set();return value.properties.every(property=>{
   if(!ts.isPropertyAssignment(property)||!(ts.isIdentifier(property.name)||ts.isStringLiteral(property.name)))return false;
   const key=property.name.text;if(key==='__proto__'||keys.has(key))return false;keys.add(key);return literal(property.initializer,depth+1);
  });
 };
 if(!literal(node))return fail();
}
