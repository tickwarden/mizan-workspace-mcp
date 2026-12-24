// AI-written (Claude): Pictures that MCP clients can show. The type comes from the first bytes, never from the file name.
export const MAX_IMAGE_BYTES=3_750_000; // 5 MB once encoded as base64
const starts=(bytes,head,at=0)=>bytes.length>=at+head.length&&bytes.subarray(at,at+head.length).equals(Buffer.from(head,'latin1'));

export function imageType(bytes){
 if(starts(bytes,'\x89PNG\r\n\x1a\n'))return'image/png';
 if(starts(bytes,'\xff\xd8\xff'))return'image/jpeg';
 if(starts(bytes,'GIF87a')||starts(bytes,'GIF89a'))return'image/gif';
 if(starts(bytes,'RIFF')&&starts(bytes,'WEBP',8))return'image/webp';
 return null;
}
