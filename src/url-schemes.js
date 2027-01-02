// AI-written (Claude). shell.allowSchemes: "https://", "http://", "javascript://", with * as a wildcard ("*://" is all).
// This checks the text given to a command. A program can still build an address itself, so it is no network firewall;
// only an empty list cuts the network (in the sandbox).
import {compileGlob} from './glob.js';

const PATTERN=/^[a-z*][a-z0-9+.*-]*(?::(?:\/\/)?)?$/i;
export const validSchemePattern=value=>PATTERN.test(value);
// AI-written fix (Claude): the first pattern may only start where a run of scheme characters starts. Starting at every
// letter took quadratic time on a long text without "://" and stalled the server.
const FOUND=[/(?<![a-z0-9+.-])[0-9+.-]*([a-z][a-z0-9+.-]*):\/\//gi,/(?<![a-z0-9+.-])(javascript|vbscript):/gi,/(?<![a-z0-9+.-])(data):(?=[a-z0-9.+-]*[\/;,])/gi];
export function checkSchemes(allow,texts){
  const rules=allow.map(value=>compileGlob(value.toLowerCase().replace(/:(\/\/)?$/,''),{paths:false}));
  for(const text of texts)for(const pattern of FOUND)for(const match of String(text).matchAll(pattern)){
    const scheme=match[1].toLowerCase();
    if(!rules.some(rule=>rule(scheme)))throw new Error(`url_scheme_not_allowed: ${scheme}`);
  }
}
