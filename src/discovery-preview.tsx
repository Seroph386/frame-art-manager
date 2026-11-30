import React,{useEffect,useRef,useState} from 'react';

/** Request only visible cards. Abort pending fetches when leaving Discover or
 * replacing a result set. Once loaded, retain the local blob until unmount.
 */
export function DiscoveryPreview({url,alt,eager=false}:{url:string;alt:string;eager?:boolean}){
  const element=useRef<HTMLSpanElement>(null);
  const [image,setImage]=useState<{url:string;blob:string}|null>(null);
  const [failed,setFailed]=useState(false);
  useEffect(()=>{
    const controller=new AbortController();
    let blob:string|null=null,started=false;
    let observer:IntersectionObserver|undefined;
    setImage(null);setFailed(false);
    const start=()=>{
      if(started||controller.signal.aborted)return;
      started=true;observer?.disconnect();
      void (async()=>{
        try{
          const response=await fetch(url,{signal:controller.signal});
          if(!response.ok)throw new Error('Preview unavailable');
          const data=await response.blob();
          if(controller.signal.aborted)return;
          blob=URL.createObjectURL(data);setImage({url,blob});
        }catch{if(!controller.signal.aborted)setFailed(true);}
      })();
    };
    if(eager||typeof IntersectionObserver==='undefined')start();
    else if(element.current){
      observer=new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))start();});
      observer.observe(element.current);
    }
    return ()=>{observer?.disconnect();controller.abort();if(blob)URL.revokeObjectURL(blob);};
  },[url,eager]);
  return <span ref={element} className="discovery-preview">{image?.url===url?<img src={image.blob} alt={alt} decoding="async"/>:<span className="muted">{failed?'Preview unavailable':'Preview pending'}</span>}</span>;
}
