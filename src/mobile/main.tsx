import {createRoot} from 'react-dom/client'
import {App} from './App'
import './styles.css'
const code=new URLSearchParams(location.hash.slice(1)).get('pair')
if(location.hash)history.replaceState(null,'','/')
createRoot(document.getElementById('root')!).render(<App pairCode={code??''}/>)
if('serviceWorker' in navigator)void navigator.serviceWorker.register('/sw.js').catch(()=>{})
