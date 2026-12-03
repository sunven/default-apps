import {useCallback,useEffect,useRef,useState} from 'react'
import {Events} from '@wailsio/runtime'
import type {} from '../bindings/github.com/wailsapp/wails/v3/internal/eventdata'
import {message} from './errors'

type Options<T>={
 event:string
 load:()=>Promise<T>
 label:string
 onLoaded?:(value:T)=>void
 onAccepted?:(value:T)=>void
}

// One backend channel: version-fenced accepts, a single-flight initial snapshot
// with retry, and cleanup fenced against stale promises across remounts.
export function useSnapshotChannel<T extends {version:number}>({event,load,label,onLoaded,onAccepted}:Options<T>){
 const [snapshot,setSnapshot]=useState<T|null>(null)
 const [snapshotError,setSnapshotError]=useState('')
 const [loadingSnapshot,setLoadingSnapshot]=useState(false)
 const mounted=useRef(true)
 const version=useRef(-1)
 const request=useRef<symbol|null>(null)
 const loaded=useRef(onLoaded)
 const accepted=useRef(onAccepted)
 loaded.current=onLoaded
 accepted.current=onAccepted
 const accept=useCallback((value:T)=>{
  if(!mounted.current||value.version<=version.current)return false
  version.current=value.version
  setSnapshot(value)
  setSnapshotError('')
  accepted.current?.(value)
  return true
 },[])
 const retrySnapshot=useCallback(async()=>{
  if(!mounted.current||request.current||version.current>=0)return
  const sentinel=Symbol();request.current=sentinel;setLoadingSnapshot(true)
  try{
   const value=await load()
   if(!mounted.current||request.current!==sentinel)return
   if(version.current<0)loaded.current?.(value)
   accept(value)
  }catch(error){
   if(mounted.current&&request.current===sentinel&&version.current<0)setSnapshotError(`无法读取${label}：${message(error)}`)
  }finally{
   if(request.current===sentinel){request.current=null;if(mounted.current)setLoadingSnapshot(false)}
  }
 },[accept,load,label])
 useEffect(()=>{
  mounted.current=true
  const off=Events.On(event,event=>accept(event.data))
  void retrySnapshot()
  return()=>{mounted.current=false;request.current=null;off()}
 },[accept,retrySnapshot,event])
 return {snapshot,accept,snapshotError,loadingSnapshot,retrySnapshot}
}
