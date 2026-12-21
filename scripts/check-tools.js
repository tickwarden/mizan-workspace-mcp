import {ToolEngine,toolDefinitions} from '../src/tools.js';

const tools=toolDefinitions(),names=new Set();
for(const tool of tools){
 if(!/^mizan_[a-z0-9_]+$/.test(tool.name))throw new Error(`invalid tool name: ${tool.name}`);
 if(names.has(tool.name))throw new Error(`duplicate tool name: ${tool.name}`);
 names.add(tool.name);
 if(!tool.description||tool.description.length<20)throw new Error(`missing tool documentation: ${tool.name}`);
 if(typeof ToolEngine.prototype[`_${tool.name}`]!=='function')throw new Error(`missing tool handler: ${tool.name}`);
 const schema=tool.inputSchema;
 if(schema?.type!=='object'||schema.additionalProperties!==false||!schema.properties||typeof schema.properties!=='object')throw new Error(`tool must expose a closed object schema: ${tool.name}`);
 const required=schema.required||[];
 if(required.some(key=>!Object.hasOwn(schema.properties,key)))throw new Error(`unknown required property: ${tool.name}`);
}
console.log(`Validated ${tools.length} unique, documented, closed-schema MCP tools.`);
