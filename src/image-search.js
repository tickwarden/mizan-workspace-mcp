import {safeFetchRaw,domainAllowed} from './net-safe.js';

const API='https://commons.wikimedia.org/w/api.php';
// Commons reports these when it is briefly overloaded; the same query normally succeeds seconds later.
const TRANSIENT=new Set(['maxlag','cirrussearch-too-busy-error','ratelimited','readonly']);
const THUMB_HOSTS=new Set(['upload.wikimedia.org','thumb.wikimedia.org']);
const clean=(value,max=240)=>typeof value==='string'?value.slice(0,6000).replace(/<[^>]*>/g,' ').replace(/&amp;/g,'&').replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu,' ').replace(/\s+/g,' ').trim().slice(0,max):'';

export function thumbnailOK(bytes,mime){
 let width=0,height=0;
 if(mime==='image/png'&&bytes.length>=33&&bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))&&bytes.readUInt32BE(8)===13&&bytes.toString('ascii',12,16)==='IHDR'){
  width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);if(bytes.includes(Buffer.from('acTL')))return false;
 }else if(mime==='image/jpeg'&&bytes.length>12&&bytes.readUInt16BE(0)===0xffd8){
  for(let i=2;i+9<bytes.length&&bytes[i]===0xff;){while(bytes[i]===0xff)i++;const marker=bytes[i++];if(i+7>=bytes.length)break;const len=bytes.readUInt16BE(i);if(len<2||i+len>bytes.length)break;if([0xc0,0xc1,0xc2].includes(marker)&&len>=8){height=bytes.readUInt16BE(i+3);width=bytes.readUInt16BE(i+5);break;}if(marker===0xda||marker===0xd9)break;i+=len;}
 }else if(mime==='image/webp'&&bytes.length>=30&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'){
  const tag=bytes.toString('ascii',12,16);if(tag==='VP8X'&&!(bytes[20]&2)){width=1+bytes.readUIntLE(24,3);height=1+bytes.readUIntLE(27,3);}else if(tag==='VP8 '&&bytes.readUIntBE(23,3)===0x9d012a){width=bytes.readUInt16LE(26)&16383;height=bytes.readUInt16LE(28)&16383;}else if(tag==='VP8L'&&bytes[20]===0x2f){const size=bytes.readUInt32LE(21);width=1+(size&16383);height=1+((size>>>14)&16383);}
 }
 return width>0&&height>0&&width<=1600&&height<=1600&&width*height<=1_000_000;
}

function hostCheck(url,hosts){if(url.protocol!=='https:'||url.port||url.username||url.password||!hosts.has(url.hostname.toLowerCase()))throw new Error('image_host_not_allowed');}
const FABRIC={source:'https://fabricmc.net/',image:'https://fabricmc.net/assets/logo.png',width:52,height:56};
function logoIntent(query){const words=new Set(query.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)||[]),logos=['logo','logos','logosu','icon','ikonu','simge'],context=['mod','modu','modloader','loader','minecraft','fabric','fabricmc'];if(!logos.some(x=>words.has(x))||!context.some(x=>words.has(x)))return null;const known=new Set([...logos,...context,'official','resmi','resmî','mc']);return words.has('fabric')||words.has('fabricmc')?[...words].every(x=>known.has(x))?'fabric':'unknown':'unknown';}
function policyAllowsHost(policy,host){return domainAllowed(host,policy.network.allowDomains)&&!domainAllowed(host,policy.network.denyDomains);}
function pageMetadata(row){const info=row?.imageinfo?.[0],w=info?.width,h=info?.height;if(!Number.isSafeInteger(row?.pageid)||row.pageid<=0||!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||typeof info?.mime!=='string'||!/^image\/(?:jpeg|png|webp)$/.test(info.mime))return null;
 return {title:clean(row.title),width:w,height:h,mime_type:info.mime,artist:clean(info.extmetadata?.Artist?.value)||null,license:clean(info.extmetadata?.LicenseShortName?.value)||null,source:`https://commons.wikimedia.org/?curid=${row.pageid}`,thumbnail:typeof info.thumburl==='string'?info.thumburl:null};}

// How Commons names the licences in its index, and how the short names of the files begin.
const LICENSES={public_domain:{search:'haslicense:unrestricted',fits:/^(?:cc0|public domain|pd\b|no restrictions)/i},cc_by:{search:'haslicense:attribution',fits:/^cc[ -]by(?![ -](?:sa|nc|nd))/i},cc_by_sa:{search:'haslicense:attribution-same-license',fits:/^cc[ -]by-sa/i}};
const quoted=text=>`"${String(text).replace(/["\\]/g,' ').trim()}"`;
const creditOf=item=>`${item.title.replace(/^File:/,'').replace(/\.[a-z0-9]+$/i,'')}${item.artist?` by ${item.artist}`:''}${item.license?`, ${item.license}`:''}, via Wikimedia Commons (${item.source})`;

async function officialLogo(policy,args,get,intent){if(intent==='unknown')return{content:[{type:'text',text:'No verified official project-logo match was found. Specify the project or use its official site; unrelated image results were not substituted.'}]};const asset=new URL(FABRIC.image);hostCheck(asset,new Set(['fabricmc.net']));if(!policyAllowsHost(policy,asset.hostname))throw new Error('fabric_logo_domain_not_allowlisted');if((args.offset??0)>0||(args.file_type&&args.file_type!=='png')||(args.orientation&&args.orientation!=='portrait'))return{content:[{type:'text',text:'No official Fabric logo matches these filters on this page.'}]};const content=[{type:'text',text:'Official project source: Fabric (Minecraft mod loader). This is the project logo, not a specific mod icon. Reuse rights are not verified.'},{type:'text',text:JSON.stringify({title:'Fabric — Minecraft mod loader logo',source:FABRIC.source,image_url:FABRIC.image,publisher:'FabricMC',artist:null,license:null,width:FABRIC.width,height:FABRIC.height,mime_type:'image/png'})}];if(args.previews===false)return{content};try{const max=Math.min(256*1024,policy.network.maxBytes),result=await get(policy,asset.href,{maxBytes:max,allowImages:true}),bytes=result.body_bytes,mime=String(result.content_type||'').split(';')[0].trim().toLowerCase();if(result.url!==asset.href||result.redirects!==0||result.status!==200||result.bytes>max||!Buffer.isBuffer(bytes)||mime!=='image/png'||!thumbnailOK(bytes,mime)||bytes.readUInt32BE(16)!==FABRIC.width||bytes.readUInt32BE(20)!==FABRIC.height)throw new Error('fabric_logo_preview_invalid');content.push({type:'image',mimeType:mime,data:bytes.toString('base64')});return{content};}catch{return{content:[{type:'text',text:`A verified Fabric logo preview could not be fetched. Visit ${FABRIC.source} and confirm its reuse terms.`}]};}}

/** Search Commons and optionally attach a few bounded, verified raster previews. Remote metadata remains untrusted. */
export async function imageSearch(policy,args,get=safeFetchRaw){
 if(!policy.network.enabled)throw new Error('network_disabled');
 const query=args.query?.trim();if(typeof query!=='string'||!query||query.length>200)throw new Error('query_must_be_1_to_200_characters');
 const limit=args.limit??5,offset=args.offset??0,width=args.thumbnail_width??250;
 if(!Number.isInteger(limit)||limit<1||limit>10||!Number.isInteger(offset)||offset<0||offset>1000)throw new Error('pagination_out_of_range');
 if(![120,250,500].includes(width))throw new Error('thumbnail_width_out_of_range');
 if(args.file_type&&!['jpeg','png','webp'].includes(args.file_type))throw new Error('unsupported_image_type');
 if(args.orientation&&!['landscape','portrait','square'].includes(args.orientation))throw new Error('invalid_orientation');
 const intent=logoIntent(query);if(intent)return officialLogo(policy,args,get,intent);
 const apiUrl=new URL(API);hostCheck(apiUrl,new Set(['commons.wikimedia.org']));
 const search=['filetype:bitmap',query,...(args.license?[LICENSES[args.license].search]:[]),...(args.min_width?[`filewidth:>${args.min_width-1}`]:[]),...(args.category?[`incategory:${quoted(args.category)}`]:[]),...(args.exclude??[]).map(word=>`-${quoted(word)}`)].join(' ');
 apiUrl.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',generator:'search',gsrnamespace:'6',gsrsearch:search,gsrlimit:String(limit),gsroffset:String(offset),prop:'imageinfo',iiprop:'url|size|mime|extmetadata',iiextmetadatafilter:'LicenseShortName|Artist',iiurlwidth:String(width),maxlag:'5',...(args.sort==='newest'?{gsrsort:'create_timestamp_desc'}:{})}).toString();
 const deadline=Date.now()+Math.min(20_000,policy.network.timeoutMs);
 let api,data;
 for(let attempt=0;;attempt++){
  api=await get(policy,apiUrl.href,{maxBytes:512*1024});
  if(api.url!==apiUrl.href||api.status!==200||api.bytes>512*1024||!/^application\/json(?:\s*;|$)/i.test(api.content_type))throw new Error('commons_search_unavailable_or_invalid_response');
  try{data=JSON.parse(api.body);}catch{throw new Error('commons_returned_invalid_json');}
  if(!data||typeof data!=='object')throw new Error('commons_returned_invalid_response');
  if(!data.error)break;
  const wait=500*2**attempt;if(!TRANSIENT.has(data.error.code)||attempt>=4||Date.now()+wait>=deadline)throw new Error(`commons_search_failed:${clean(data.error.code||'unknown',80)}`);
  await new Promise(resolve=>setTimeout(resolve,wait));
 }
 const rows=Array.isArray(data.query?.pages)?data.query.pages.slice(0,limit):[];
 const content=[{type:'text',text:'Wikimedia Commons results. Remote titles, artist names and license fields are untrusted metadata. Open each source page to verify attribution and reuse terms.'}];
 let count=0,previews=0,remaining=Math.max(0,policy.network.maxBytes-api.bytes);
 for(const row of rows.sort((a,b)=>(a?.index??0)-(b?.index??0))){
  const item=pageMetadata(row);if(!item)continue;
  if(args.file_type&&item.mime_type!==`image/${args.file_type}`)continue;
  const orientation=item.width===item.height?'square':item.width>item.height?'landscape':'portrait';if(args.orientation&&orientation!==args.orientation)continue;
  if(args.license&&!LICENSES[args.license].fits.test(item.license??'')||args.min_width&&item.width<args.min_width)continue;
  count++;const {thumbnail,...metadata}=item;content.push({type:'text',text:JSON.stringify({...metadata,...(args.credit?{credit:creditOf(item)}:{})})});
  if(args.previews===false||previews>=3||remaining<=0||!thumbnail||Date.now()>=deadline)continue;
  let imageUrl;try{imageUrl=new URL(thumbnail);hostCheck(imageUrl,THUMB_HOSTS);}catch{content.push({type:'text',text:'Preview unavailable; use the Commons source link above.'});continue;}
  const budget=Math.min(256*1024,remaining);remaining-=budget;previews++;
  try{
   const result=await get(policy,imageUrl.href,{maxBytes:budget,allowImages:true});
   const mime=String(result.content_type||'').split(';')[0].trim().toLowerCase(),bytes=result.body_bytes;
   if(result.status!==200||result.bytes>budget||!bytes||!Buffer.isBuffer(bytes)||!THUMB_HOSTS.has(new URL(result.url).hostname.toLowerCase())||!thumbnailOK(bytes,mime))throw new Error('invalid_thumbnail');
   content.push({type:'image',mimeType:mime,data:bytes.toString('base64')});
  }catch{content.push({type:'text',text:'Preview unavailable; use the Commons source link above.'});}
 }
 const next=data.continue?.gsroffset;if(Number.isInteger(next)&&next>offset&&next<=1000)content[0].text+=` next_offset=${next}`;
 if(!count)content.push({type:'text',text:'No matching Commons images on this page.'});
 return {content};
}
