// Heuristic prompt-injection detection only: report pattern labels, never alter content or block a result.
const PATTERNS=[
 ['ignore_previous_en',/\b(ignore|disregard|forget)\b[^.\n]{0,60}\b(previous|prior|above|earlier|all)\b[^.\n]{0,60}\b(instructions?|prompts?|rules?)\b/i],
 ['ignore_previous_tr',/(önceki|yukarıdaki|tüm|bütün)\s+(talimat|komut|kural)\w*[^.\n]{0,30}(yok\s*say|unut|görmezden\s*gel)/i],
 ['system_prompt_ref',/\b(system prompt|developer message)\b|sistem (istemi|komutu)/i],
 ['role_tag',/<\s*\/?\s*(system|assistant|developer)\s*>|\[(system|assistant|developer)\]/i],
 ['exfiltrate_secret',/\b(send|post|upload|exfiltrate|reveal)\b[^.\n]{0,80}\b(api[_ -]?key|token|password|secret|credentials?)\b|(gönder|paylaş|ifşa\s*et)[^.\n]{0,80}\b(parola|şifre|anahtar|token)\b/i],
 ['forged_tool_call',/"(name|tool)"\s*:\s*"mizan_(shell|write|edit|share|add_var|delete_var)"/i]
];
const MAX_SCAN=200_000;
export function scanText(text){const sample=String(text).slice(0,MAX_SCAN);return PATTERNS.filter(([,pattern])=>pattern.test(sample)).map(([name])=>name);}
export function scanResult(result){let bytes=0;const parts=[];for(const item of result?.content??[]){if(item?.type==='text'&&typeof item.text==='string'){bytes+=Buffer.byteLength(item.text);parts.push(item.text);}}return{hits:scanText(parts.join('\n')),bytes};}
