import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import AppShell from "./app/AppShell";
import { AppErrorBoundary } from "./app/AppErrorBoundary";
import { setupI18n } from "./i18n";
import "./style.css";

// 首绘先按系统语言渲染；真实设置加载后由 AppShell 在显示窗口前切换，用户看不到中间态。
setupI18n(undefined);

createRoot(document.getElementById("app")!).render(
  <StrictMode>
    <AppErrorBoundary>
      <AppShell />
    </AppErrorBoundary>
  </StrictMode>,
);

// TEMP_EDITOR_ROUTE_PROBE
if (window.__TAURI_INTERNALS__) void import("./api").then(async ({api})=>{
 const delay=(n:number)=>new Promise(r=>setTimeout(r,n));await delay(1800);
 const visible=(e:Element)=>!!(e as HTMLElement).offsetParent;
 const button=(text:string)=>[...document.querySelectorAll<HTMLButtonElement>("button")].find(b=>b.textContent?.trim()===text&&visible(b));
 const sample=async(action:()=>void)=>{const rows:unknown[]=[];const t=performance.now();action();for(let i=0;i<30;i++){await new Promise(requestAnimationFrame);const e=[...document.querySelectorAll<HTMLElement>('main .apple-edit-content')].find(visible);rows.push({ms:Math.round(performance.now()-t),page:e?.parentElement?.className,transform:e?getComputedStyle(e).transform:null,height:e?.getBoundingClientRect().height,loading:!!document.querySelector('main [role="status"]')});}return rows};
 const results=[];
 for(let index=0;index<3;index++){
 document.querySelector<HTMLButtonElement>('button[aria-label="Codex"]')?.click();await delay(80);
 const card=document.querySelectorAll<HTMLElement>('.profile-list [title="单击编辑"]')[index];if(!card)continue;
 results.push({kind:'existing',index,rows:await sample(()=>card.click())});button('取消')?.click();await delay(120);
 }
 button('添加供应商')?.click();await delay(120);
 const preset=[...document.querySelectorAll<HTMLButtonElement>('main button')].find(b=>b.textContent?.startsWith('MiniMax')&&visible(b));
 if(preset)results.push({kind:'preset',rows:await sample(()=>preset.click())});
 await api.reportStartupMark('editor_route_probe',Math.round(performance.now()),JSON.stringify(results));
 button('取消')?.click();
});
