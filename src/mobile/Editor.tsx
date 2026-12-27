import {useEffect,useState,useRef} from 'react'
import {parseMarkdownBlocks,type InlineToken} from '../renderer/lib/markdown-safe'
import {isDraftDirty,reconcileExternalSnapshot,type EditorDraft,type EditorSnapshot} from '../renderer/lib/editor-state'
import {tasks,editTask,addTask,groups} from '../renderer/lib/roadmap'
import {api,ApiError,session} from './api'

function inline(tokens:InlineToken[]){
 return tokens.map((t,i)=>t.type==='code'?<code key={i}>{t.text}</code>:t.type==='bold'?<strong key={i}>{t.text}</strong>:t.type==='link'?<a key={i} href={t.href} target="_blank" rel="noopener noreferrer">{t.text}</a>:t.text)
}
function Markdown({text}:{text:string}){
 return <article>{parseMarkdownBlocks(text).map((b,i)=>{
 if(b.type==='hr')return <hr key={i}/>
 if(b.type==='code')return <pre key={i}>{b.content}</pre>
 if(b.type==='heading')return <h3 key={i}>{inline(b.tokens)}</h3>
 if(b.type==='quote')return <blockquote key={i}>{inline(b.tokens)}</blockquote>
 if(b.type==='table')return <table key={i}><thead><tr>{b.headers.map((h,j)=><th key={j}>{inline(h)}</th>)}</tr></thead><tbody>{b.rows.map((r,j)=><tr key={j}>{r.map((c,k)=><td key={k}>{inline(c)}</td>)}</tr>)}</tbody></table>
 return <p key={i}>{b.prefix}{inline(b.tokens)}</p>
 })}</article>
}
type FileData={sha256:string;content?:string;aiContent?:string;userContent?:string}
const snapshot=(file:FileData):EditorSnapshot=>({sha:file.sha256,ai:file.aiContent??'',body:file.content??file.userContent??''})
export function Editor({path,tick}:{path:string,tick:number}){
 const road=path==='/roadmap'
 const key='draft.'+session()?.deviceId+path
 const [draft,set]=useState<EditorDraft|undefined>(()=>JSON.parse(localStorage.getItem(key)??'null')??undefined)
 const [latest,update]=useState<EditorSnapshot>(),[message,tell]=useState(''),[busy,wait]=useState(false)
 const [group,pick]=useState(''),[title,rename]=useState('')
 const writing=useRef(false)
 useEffect(()=>{
 let active=true
 if(!writing.current)api<FileData>(path).then(data=>{
 if(active&&!writing.current){
 const next=snapshot(data)
 update(next);set(prev=>reconcileExternalSnapshot(prev,next).draft);tell('')
 }
 }).catch(e=>{if(active){tell(e.message);update(undefined)}})
 return ()=>{active=false}
 },[path,tick])
 function remember(d:EditorDraft){
 set(d)
 if(isDraftDirty(d)||d.conflict)localStorage.setItem(key,JSON.stringify({...d,base:{...d.base,ai:''}}))
 else localStorage.removeItem(key)
 }
 async function save(text:string,overwrite=false){
 if(!draft||writing.current)return
 const expectedSha256=overwrite?latest?.sha:draft.base.sha
 if(!expectedSha256)return
 writing.current=true;wait(true);tell('')
 remember({...draft,text})
 try{
 const result=await api<FileData>(road?path:path+'/user-zone','PUT',{expectedSha256,...(road?{content:text}:{userContent:text})})
 const base=snapshot(result)
 update(base);remember({base,text:base.body,conflict:false});tell('已保存')
 }catch(e){
 if(e instanceof ApiError&&e.status===409&&e.code==='MARKDOWN_CONFLICT'){
 update(e.latest?snapshot(e.latest as FileData):undefined);remember({...draft,text,conflict:true})
 }
 tell((e as Error).message)
 }finally{writing.current=false;wait(false)}
 }
 async function copy(){
 if(!draft)return
 try{await navigator.clipboard.writeText(draft.text);tell('已复制草稿')}catch{const text=document.querySelector<HTMLTextAreaElement>('#copy-draft');text?.focus();text?.select();tell('请长按选择复制')}
 }
 if(!draft)return <section>{message||'读取中…'}</section>
 const disabled=busy||draft.conflict||!latest
 return <>
 {!road&&<section><h2>AI 总结</h2><Markdown text={latest?.ai??draft.base.ai}/></section>}
 <section><h2>{road?'未来计划':'手写复盘'}</h2>
 {road?<fieldset disabled={disabled}>
 {tasks(draft.text).map(t=><div className="row" key={t.index}><label><input type="checkbox" checked={t.done} onChange={()=>save(editTask(draft.text,t.index,!t.done))}/><span><small>{t.group}</small><br/>{t.name}</span></label>
 <button className="light" onClick={()=>{const name=prompt('修改计划',t.name);if(name?.trim())void save(editTask(draft.text,t.index,name))}}>改名</button></div>)}
 <input list="groups" placeholder="分组（默认其他计划）" value={group} onChange={e=>pick(e.target.value)}/><datalist id="groups">{groups(draft.text).map(g=><option key={g}>{g}</option>)}</datalist>
 <div className="row"><input value={title} onChange={e=>rename(e.target.value)} placeholder="下一步要做什么？"/><button disabled={!title.trim()} onClick={()=>{void save(addTask(draft.text,group,title));rename('')}}>新增</button></div>
 </fieldset>:<textarea rows={9} disabled={busy} value={draft.text} onChange={e=>remember({...draft,text:e.target.value})}/>}
 {message&&<p role="status">{message}</p>}
 {draft.conflict?<div><h3>电脑端已变更，请核对后选择</h3>
 <pre>{latest?.body??'原文档不存在或连接中断'}</pre>
 <textarea id="copy-draft" readOnly value={draft.text}/>
 <button className="light" disabled={!latest||busy} onClick={()=>{if(latest){remember({base:latest,text:latest.body,conflict:false});tell('')}}}>重新加载</button>
 <button className="light" onClick={copy}>复制我的草稿</button>
 <button disabled={!latest||busy} onClick={()=>{if(confirm('确定以草稿覆盖上方版本？'))void save(draft.text,true)}}>强制覆盖</button></div>:
 (!road||isDraftDirty(draft))&&<button disabled={disabled||!isDraftDirty(draft)} onClick={()=>save(draft.text)}>{busy?'保存中…':isDraftDirty(draft)?'保存草稿到电脑':'已同步'}</button>}
 </section></>
}
