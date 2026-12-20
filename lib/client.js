/**
 * dsh-bookcase 客户端：独立的左栏「书柜」入口 + 原生 React 主面板。
 * 不再使用 iframe：DSH 的真实桌面窗口里跨端口 iframe 没有渲染出来。
 * 面板直接调用书柜自己的回环接口 http://127.0.0.1:16303/api/bookcase/*；
 * 只读进度、开关与主人审批，不执行任何书柜正文读取。
 */
window.__ModuleLoader__.load({
  id: 'dsh-bookcase',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require('react');
    const h = React.createElement;
    const API = 'http://127.0.0.1:16303/api/bookcase';
    const POLL_MS = 2500;
    const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
    const IMPORT_PREVIEW_CHARS = 180;
    const SHELF_PAGE_SIZE = 15;

    const CSS = `
.bk-root{height:100%;width:100%;overflow-y:auto;overflow-x:hidden;position:relative;color:#23332d;font-family:"Segoe UI","PingFang SC","Microsoft YaHei UI","Microsoft YaHei",sans-serif;line-height:1.6;background:radial-gradient(1000px 620px at 82% -10%,rgba(225,192,143,.48),transparent 64%),radial-gradient(800px 560px at -8% 50%,rgba(115,145,127,.16),transparent 66%),linear-gradient(180deg,#f7f1e6,#f3ecdf 48%,#ece3d3);-webkit-font-smoothing:antialiased}
.bk-root *{box-sizing:border-box}
.bk-root button{font:inherit}
.bk-root button:focus-visible,.bk-root a:focus-visible{outline:3px solid rgba(180,123,69,.72);outline-offset:3px}
.bk-shell{max-width:1160px;margin:0 auto;padding:38px 36px 42px;position:relative}
.bk-hero{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:end;gap:28px;padding-bottom:32px}
.bk-eyebrow{display:flex;align-items:center;gap:11px;margin:0 0 12px;color:#1f4a3d;font-size:12px;font-weight:700;letter-spacing:.24em}
.bk-eyebrow-line{display:inline-block;width:30px;height:1px;background:#b47b45}
.bk-title{margin:0;color:#23332d;font-family:"Songti SC","STSong","Noto Serif CJK SC","Noto Serif SC","Source Han Serif SC",SimSun,serif;font-weight:700;font-size:clamp(3.8rem,6.8vw,5.6rem);line-height:.98;letter-spacing:.05em}
.bk-title-mark{color:#b47b45;font-weight:400}
.bk-lede{margin:17px 0 0;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:clamp(1.05rem,1.8vw,1.28rem);line-height:1.8;letter-spacing:.02em}
.bk-lede-soft{color:#5f6c63;font-size:.92em}
.bk-reading{display:flex;align-items:center;gap:18px;min-width:292px;margin-bottom:3px;padding:17px 18px 17px 20px;background:rgba(255,250,241,.74);border:1px solid rgba(35,51,45,.13);border-radius:19px;box-shadow:0 12px 30px rgba(55,46,28,.06)}
.bk-reading.bk-off{background:rgba(246,235,226,.8)}
.bk-reading.bk-off .bk-control-label{color:#a5543e}
.bk-reading-copy{flex:1;min-width:0}
.bk-control-label{margin:0;font-size:14px;font-weight:700;letter-spacing:.03em}
.bk-control-hint{margin:3px 0 0;color:#5f6c63;font-size:12px;line-height:1.55}
.bk-switch{border:0;padding:4px;margin:-4px;background:transparent;border-radius:99px;cursor:pointer;flex:none}
.bk-switch:disabled{cursor:wait;opacity:.58}
.bk-switch-track{display:block;position:relative;width:52px;height:29px;border-radius:99px;background:#1f4a3d;box-shadow:inset 0 1px 3px rgba(0,0,0,.18);transition:background .2s}
.bk-switch-knob{position:absolute;top:4px;left:27px;width:21px;height:21px;border-radius:50%;background:#fffaf0;box-shadow:0 2px 5px rgba(0,0,0,.24);transition:left .2s}
.bk-switch[aria-checked="false"] .bk-switch-track{background:#b4a99a}
.bk-switch[aria-checked="false"] .bk-switch-knob{left:4px;background:#f7efe3}
.bk-notice{position:relative;margin:0 0 24px;padding:11px 16px 11px 40px;border-radius:12px;font-size:13.5px;line-height:1.65;border:1px solid transparent}
.bk-notice::before{position:absolute;left:16px;top:10px;font-weight:800}
.bk-notice-success{color:#204e3f;background:#e5f0e7;border-color:rgba(31,74,61,.16)}
.bk-notice-success::before{content:"✓"}
.bk-notice-error{color:#813a2a;background:#f8e5dc;border-color:rgba(165,84,62,.24)}
.bk-notice-error::before{content:"!"}
.bk-notice-info{color:#315648;background:rgba(224,236,228,.8);border-color:rgba(31,74,61,.12)}
.bk-notice-info::before{content:"i";font-family:Georgia,serif;font-style:italic}
.bk-section{margin-bottom:42px}
.bk-section-head{display:flex;justify-content:space-between;align-items:center;gap:18px;margin-bottom:19px}
.bk-heading-main{display:flex;align-items:center;gap:15px;min-width:0}
.bk-section-num{align-self:stretch;display:flex;align-items:center;padding-right:15px;border-right:1px solid rgba(180,123,69,.42);color:#b47b45;font-family:Georgia,"Times New Roman",serif;font-size:14px;letter-spacing:.06em}
.bk-kicker{margin:0 0 1px;color:#5f6c63;font-size:11.5px;font-weight:600;letter-spacing:.1em}
.bk-h2{margin:0;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-weight:700;font-size:clamp(1.45rem,2.6vw,1.85rem);letter-spacing:.05em;line-height:1.3}
.bk-head-side{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:11px}
.bk-meta{margin:0;color:#5f6c63;font-size:12px}
.bk-refresh{display:inline-flex;align-items:center;gap:5px;padding:6px 11px;border-radius:99px;border:1px solid rgba(35,51,45,.2);background:rgba(255,250,241,.58);color:#5f6c63;font-size:12px;cursor:pointer}
.bk-refresh:hover:not(:disabled){color:#1f4a3d;border-color:rgba(31,74,61,.4);background:rgba(255,250,241,.92)}
.bk-refresh:disabled{cursor:wait;opacity:.6}
.bk-refresh.bk-spinning svg{animation:bk-spin .9s linear infinite}
@keyframes bk-spin{to{transform:rotate(360deg)}}
.bk-shelf{display:grid;grid-template-columns:repeat(auto-fit,minmax(202px,1fr));gap:15px}
.bk-book{--bk-a:#b47b45;--bk-b:rgba(180,123,69,.12);position:relative;display:flex;flex-direction:column;min-height:244px;padding:19px 18px 18px 24px;border-radius:7px 16px 16px 7px;border:1px solid rgba(35,51,45,.11);background:linear-gradient(110deg,rgba(255,255,255,.68),transparent 45%),#fffaf1;box-shadow:0 14px 34px rgba(55,46,28,.075),0 2px 4px rgba(55,46,28,.04);overflow:hidden}
.bk-book[data-tone="1"]{--bk-a:#456d62;--bk-b:rgba(69,109,98,.12)}
.bk-book[data-tone="2"]{--bk-a:#9a634c;--bk-b:rgba(154,99,76,.12)}
.bk-book[data-tone="3"]{--bk-a:#7a6b4d;--bk-b:rgba(122,107,77,.13)}
.bk-book::before{content:"";position:absolute;left:0;top:0;bottom:0;width:7px;background:var(--bk-a);box-shadow:inset -1px 0 0 rgba(255,255,255,.24)}
.bk-book::after{content:"阅";position:absolute;right:10px;bottom:-19px;font-family:"Songti SC","STSong",SimSun,serif;font-size:100px;line-height:1;color:var(--bk-a);opacity:.045;pointer-events:none}
.bk-book.bk-current{border-color:rgba(180,123,69,.4);box-shadow:0 16px 38px rgba(55,46,28,.09),0 0 0 1px rgba(180,123,69,.18)}
.bk-book-top{position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:8px}
.bk-book-num{color:#8b9388;font-family:Georgia,"Times New Roman",serif;font-size:11px;letter-spacing:.12em}
.bk-chip{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:99px;background:var(--bk-b);color:var(--bk-a);font-size:11px;font-weight:700;white-space:nowrap}
.bk-chip[data-status="finished"]{background:rgba(31,74,61,.11);color:#1f4a3d}
.bk-chip[data-status="changed"],.bk-chip[data-status="unreadable"],.bk-chip[data-status="unavailable"]{background:rgba(165,84,62,.12);color:#a5543e}
.bk-book-title{position:relative;z-index:1;margin:18px 0 0;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:19px;font-weight:700;line-height:1.45;letter-spacing:.015em;overflow-wrap:anywhere}
.bk-book-sub{margin:3px 0 0;min-height:1.2em;color:#8b9388;font-size:10.5px;letter-spacing:.04em}
.bk-current-flag{display:inline-flex;align-items:center;gap:6px;margin-top:8px;color:var(--bk-a);font-size:11px;font-weight:700;letter-spacing:.06em}
.bk-current-flag::before{content:"";width:13px;height:1px;background:currentColor}
.bk-progress-area{position:relative;z-index:1;margin-top:auto;padding-top:18px}
.bk-progress-copy{display:flex;justify-content:space-between;gap:8px;margin-bottom:7px;color:#5f6c63;font-size:11px}
.bk-progress-copy strong{color:#23332d;font-weight:600;font-variant-numeric:tabular-nums}
.bk-progress{display:block;width:100%;height:4px;border:0;border-radius:99px;background:rgba(35,51,45,.1);overflow:hidden;appearance:none;-webkit-appearance:none}
.bk-progress::-webkit-progress-bar{background:rgba(35,51,45,.1);border-radius:99px}
.bk-progress::-webkit-progress-value{background:var(--bk-a);border-radius:99px;transition:width .35s}
.bk-book-foot{position:relative;z-index:1;margin:11px 0 0;color:#5f6c63;font-size:11.5px;line-height:1.55}
.bk-empty{padding:30px 24px;text-align:center;border:1px dashed rgba(35,51,45,.22);border-radius:16px;background:rgba(255,250,241,.45);color:#5f6c63}
.bk-empty h3{margin:0 0 6px;font-family:"Songti SC","STSong",SimSun,serif;color:#23332d;font-size:18px;letter-spacing:.04em}
.bk-empty p{max-width:520px;margin:0 auto;font-size:13px;line-height:1.8}
.bk-rec-lede{margin:-6px 0 18px;max-width:760px;color:#5f6c63;font-size:13px;line-height:1.8}
.bk-recs{display:flex;flex-direction:column;gap:12px}
.bk-rec{--bk-r:#8a7553;position:relative;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px 22px;padding:20px 21px 19px;border-radius:17px;border:1px solid rgba(35,51,45,.11);background:rgba(255,250,241,.8);box-shadow:0 9px 24px rgba(55,46,28,.045)}
.bk-rec[data-status="interested"]{--bk-r:#b47b45;border-color:rgba(180,123,69,.3);background:linear-gradient(115deg,rgba(255,249,237,.95),rgba(251,240,220,.84))}
.bk-rec[data-status="approved"]{--bk-r:#1f4a3d;border-color:rgba(31,74,61,.24)}
.bk-rec[data-status="not_interested"],.bk-rec[data-status="declined"],.bk-rec[data-status="revoked"]{--bk-r:#8b8377;background:rgba(246,240,230,.64);box-shadow:none}
.bk-rec-main{min-width:0}
.bk-rec-top{display:flex;flex-wrap:wrap;align-items:center;gap:9px;margin-bottom:6px}
.bk-rec-badge{display:inline-flex;align-items:center;gap:5px;padding:2px 9px;border-radius:99px;color:var(--bk-r);background:rgba(138,117,83,.11);font-size:11px;font-weight:700;letter-spacing:.03em}
.bk-rec[data-status="interested"] .bk-rec-badge{background:rgba(180,123,69,.13)}
.bk-rec[data-status="approved"] .bk-rec-badge{background:rgba(31,74,61,.1)}
.bk-rec-badge::before{content:"";width:5px;height:5px;border-radius:50%;background:currentColor}
.bk-rec-time{color:#8b9388;font-size:11px;font-variant-numeric:tabular-nums}
.bk-rec-title{margin:0;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:19px;line-height:1.45;font-weight:700;letter-spacing:.015em;overflow-wrap:anywhere}
.bk-rec-source{display:flex;flex-wrap:wrap;align-items:baseline;gap:5px 8px;margin:6px 0 0;color:#5f6c63;font-size:12px}
.bk-source-label{color:#8b9388;letter-spacing:.05em;white-space:nowrap}
.bk-source-url{color:#1f4a3d;text-decoration:underline;text-decoration-color:rgba(31,74,61,.3);text-underline-offset:3px;overflow-wrap:anywhere;word-break:break-word}
.bk-rec-note{position:relative;margin:12px 0 0;padding:10px 13px 10px 33px;border-left:2px solid rgba(180,123,69,.5);border-radius:0 9px 9px 0;background:rgba(35,51,45,.035);color:#3f4d45;font-family:"Songti SC","STSong",SimSun,serif;font-size:14px;line-height:1.75;overflow-wrap:anywhere}
.bk-rec-note::before{content:"“";position:absolute;left:11px;top:3px;color:var(--bk-r);opacity:.58;font-family:Georgia,serif;font-size:29px;line-height:1}
.bk-rec-hint{margin:10px 0 0;color:#5f6c63;font-size:12px;line-height:1.7}
.bk-rec-actions{display:flex;flex-direction:column;align-items:stretch;justify-content:center;gap:7px;min-width:112px}
.bk-btn{display:inline-flex;align-items:center;justify-content:center;min-height:34px;padding:7px 14px;border-radius:10px;border:1px solid transparent;font-size:12.5px;font-weight:600;letter-spacing:.02em;cursor:pointer;white-space:nowrap;transition:transform .15s,background .15s,color .15s,border-color .15s}
.bk-btn:hover:not(:disabled){transform:translateY(-1px)}
.bk-btn:disabled{opacity:.55;cursor:wait}
.bk-btn-primary{color:#fffdf7;background:#1f4a3d;border-color:#1f4a3d;box-shadow:0 5px 13px rgba(31,74,61,.17)}
.bk-btn-primary:hover:not(:disabled){background:#15372d}
.bk-btn-ghost{color:#5f6c63;background:rgba(255,250,241,.55);border-color:rgba(35,51,45,.22)}
.bk-btn-ghost:hover:not(:disabled){color:#23332d;background:rgba(255,250,241,.95)}
.bk-btn-quiet{color:#5f6c63;background:transparent;border-color:transparent;font-weight:500}
.bk-btn-quiet:hover:not(:disabled){color:#a5543e;background:rgba(165,84,62,.07)}
.bk-btn-outline{color:#a5543e;background:rgba(255,250,241,.5);border-color:rgba(165,84,62,.32)}
.bk-btn-outline:hover:not(:disabled){background:rgba(165,84,62,.08)}
.bk-rec.bk-busy{pointer-events:none}
.bk-rec.bk-busy::after{content:"";position:absolute;right:16px;top:17px;width:12px;height:12px;border:2px solid rgba(31,74,61,.16);border-top-color:#1f4a3d;border-radius:50%;animation:bk-spin .7s linear infinite}
.bk-colophon{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px 18px;margin-top:6px;padding-top:17px;border-top:1px solid rgba(35,51,45,.12);color:#8b9388;font-size:11px;letter-spacing:.035em}
.bk-colophon p{margin:0}
.bk-book-open{position:relative;z-index:1;display:inline-flex;align-items:center;justify-content:center;gap:8px;margin-top:15px;padding:8px 14px;border:1px solid rgba(31,74,61,.23);border-radius:10px;color:#1f4a3d;background:rgba(255,250,241,.62);font-size:13px;font-weight:700;letter-spacing:.03em;cursor:pointer;transition:background .16s,transform .16s,box-shadow .16s}
.bk-book-open:hover:not(:disabled){background:#fffaf1;transform:translateY(-1px);box-shadow:0 4px 12px rgba(55,46,28,.08)}
.bk-book-open:disabled{color:#8b9388;border-color:rgba(35,51,45,.12);cursor:not-allowed}
.bk-book-open-arrow{font-family:Georgia,serif;font-size:1.05em;line-height:1}
.bk-reader-shell{max-width:920px;margin:0 auto;padding:30px 26px 34px}
.bk-reader-top{display:flex;align-items:flex-start;gap:14px;margin-bottom:16px}
.bk-reader-heading{flex:1;min-width:0}
.bk-reader-kicker{display:flex;align-items:center;gap:9px;margin:0 0 5px;color:#8b5a34;font-size:11px;font-weight:700;letter-spacing:.2em}
.bk-reader-kicker::before{content:"";display:inline-block;width:22px;height:1px;background:#b47b45}
.bk-reader-title{margin:0;color:#23332d;font-family:"Songti SC","STSong","Noto Serif CJK SC","Noto Serif SC","Source Han Serif SC",SimSun,serif;font-size:clamp(1.48rem,3vw,2.05rem);line-height:1.3;font-weight:700;letter-spacing:.025em;overflow-wrap:anywhere}
.bk-reader-actions{display:flex;gap:8px;flex:none}
.bk-reader-action{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:36px;padding:7px 12px;border:1px solid rgba(35,51,45,.15);border-radius:10px;background:rgba(255,250,241,.68);color:#385046;font-size:12px;font-weight:600;cursor:pointer;transition:background .16s,transform .16s}
.bk-reader-action:hover:not(:disabled){background:#fffaf1;transform:translateY(-1px)}
.bk-reader-action:disabled{opacity:.5;cursor:wait}
.bk-reader-hint{display:flex;align-items:center;gap:8px;margin:0 0 15px;color:#626b61;font-size:12px;line-height:1.6}
.bk-reader-hint-dot{width:6px;height:6px;border-radius:50%;background:#b47b45;flex:none}
.bk-reader-book{position:relative;min-height:430px;padding:clamp(28px,5vw,56px) clamp(24px,5vw,58px);border:1px solid rgba(91,73,44,.14);border-radius:18px;background:linear-gradient(150deg,rgba(255,252,244,.96),rgba(250,243,229,.95));box-shadow:0 18px 42px rgba(61,48,26,.09),inset 0 1px 0 rgba(255,255,255,.85);transition:opacity .16s}
.bk-reader-book[data-loading="true"]{opacity:.58}
.bk-reader-text{margin:0;color:#2c2c27;font-family:"Songti SC","STSong","Noto Serif CJK SC","Noto Serif SC","Source Han Serif SC",SimSun,serif;font-size:clamp(1.08rem,1.65vw,1.22rem);line-height:2.08;letter-spacing:.018em;text-align:justify;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.bk-ribbon{display:flex;align-items:center;gap:12px;margin:23px 0 21px;padding:11px 15px;border:1px solid rgba(178,119,64,.24);border-radius:11px;background:linear-gradient(90deg,rgba(244,225,191,.72),rgba(250,239,216,.42));color:#684426;box-shadow:0 5px 15px rgba(105,72,31,.07);font-family:"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;line-height:1.5;text-align:left;white-space:normal;letter-spacing:0}
.bk-ribbon-mark{flex:none;width:18px;height:28px;background:#b47b45;clip-path:polygon(0 0,100% 0,100% 100%,50% 76%,0 100%);filter:drop-shadow(0 2px 2px rgba(80,48,19,.18))}
.bk-ribbon-copy{display:flex;flex-direction:column;min-width:0}
.bk-ribbon-copy strong{font-size:13px;font-weight:750;letter-spacing:.04em}
.bk-ribbon-copy span{margin-top:1px;color:#826347;font-size:11.5px}
.bk-reader-warning{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin:0 0 14px;padding:10px 13px;border:1px solid rgba(178,119,64,.24);border-radius:11px;background:rgba(250,238,217,.8);color:#6b482e;font-size:12px;line-height:1.65}
.bk-reader-return{padding:4px 9px;border:1px solid rgba(140,91,49,.28);border-radius:7px;background:rgba(255,252,244,.68);color:#754b2a;font-weight:650;font-size:11.5px;cursor:pointer}
.bk-reader-return:hover{background:#fffaf1}
.bk-reader-error{margin:0 0 13px;padding:10px 13px;border-radius:10px;color:#813a2a;background:#f8e5dc;border:1px solid rgba(165,84,62,.24);font-size:12.5px;line-height:1.65}
.bk-reader-loading{min-height:360px;display:flex;align-items:center;justify-content:center;color:#7b7568;font-family:"Songti SC","STSong",SimSun,serif;font-size:15px;letter-spacing:.08em}
.bk-reader-controls{position:sticky;bottom:10px;display:grid;grid-template-columns:auto minmax(80px,1fr) auto;align-items:center;gap:15px;margin-top:16px;padding:11px 15px;border:1px solid rgba(35,51,45,.13);border-radius:15px;background:rgba(250,245,235,.94);box-shadow:0 10px 28px rgba(55,46,28,.11);backdrop-filter:blur(10px)}
.bk-reader-pagebtn{min-width:74px;min-height:37px;padding:7px 12px;border:1px solid rgba(35,51,45,.18);border-radius:10px;background:rgba(255,252,245,.76);color:#294b3e;font-size:12.5px;font-weight:700;cursor:pointer;transition:background .16s,transform .16s}
.bk-reader-pagebtn:hover:not(:disabled){background:#fffdf7;transform:translateY(-1px)}
.bk-reader-pagebtn:disabled{opacity:.35;cursor:not-allowed}
.bk-reader-meter{min-width:0}
.bk-reader-track{position:relative;height:4px;border-radius:99px;background:rgba(35,51,45,.12)}
.bk-reader-fill{position:absolute;left:0;top:0;height:100%;border-radius:99px;background:#54796a;transition:width .2s}
.bk-reader-pin{position:absolute;top:50%;width:12px;height:19px;margin-left:-6px;transform:translateY(-50%);border-radius:3px 3px 5px 5px;background:#b47b45;box-shadow:0 2px 5px rgba(95,62,25,.24);clip-path:polygon(0 0,100% 0,100% 100%,50% 76%,0 100%);transition:left .2s}
.bk-reader-readout{display:flex;justify-content:space-between;gap:10px;margin-top:8px;color:#6d756b;font-size:11px;line-height:1.3}
.bk-reader-readout strong{color:#385248;font-weight:700}
.bk-budget{display:grid;grid-template-columns:minmax(0,1fr) minmax(250px,340px);gap:18px 30px;align-items:center;margin:0 0 23px;padding:20px 22px;border:1px solid rgba(35,51,45,.12);border-radius:18px;background:linear-gradient(125deg,rgba(255,250,241,.86),rgba(238,240,228,.7));box-shadow:0 10px 28px rgba(55,46,28,.055)}
.bk-budget.bk-budget-over{border-color:rgba(165,84,62,.3);background:linear-gradient(125deg,rgba(255,246,232,.92),rgba(246,225,211,.66))}
.bk-budget-main{min-width:0}
.bk-budget-head{display:flex;align-items:center;flex-wrap:wrap;gap:7px 12px}
.bk-budget-kicker{display:inline-flex;align-items:center;gap:8px;color:#385248;font-size:12px;font-weight:750;letter-spacing:.12em}
.bk-budget-kicker::before{content:"¥";display:inline-flex;align-items:center;justify-content:center;width:21px;height:21px;border-radius:7px;color:#fffaf1;background:#1f4a3d;font-family:Georgia,serif;font-size:13px;letter-spacing:0}
.bk-budget-state{padding:3px 8px;border-radius:99px;color:#5a685e;background:rgba(31,74,61,.075);font-size:10.5px;font-weight:650}
.bk-budget-over .bk-budget-state{color:#934b36;background:rgba(165,84,62,.12)}
.bk-budget-amount{display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 6px;margin:8px 0 0;font-variant-numeric:tabular-nums}
.bk-budget-amount strong{color:#23332d;font-family:Georgia,"Times New Roman",serif;font-size:clamp(1.9rem,3vw,2.45rem);line-height:1.12;font-weight:600;letter-spacing:-.015em}
.bk-budget-over .bk-budget-amount strong{color:#a5543e}
.bk-budget-amount span{color:#69756b;font-size:12.5px}
.bk-budget-meter{height:6px;margin-top:11px;overflow:hidden;border-radius:99px;background:rgba(35,51,45,.11)}
.bk-budget-meter i{display:block;height:100%;border-radius:99px;background:linear-gradient(90deg,#739784,#1f4a3d);transition:width .25s}
.bk-budget-over .bk-budget-meter i{background:linear-gradient(90deg,#cc8a66,#a5543e)}
.bk-budget-note{margin:10px 0 0;color:#40584d;font-size:12.5px;font-weight:600;line-height:1.65}
.bk-budget-over .bk-budget-note{color:#874632}
.bk-budget-small{margin:4px 0 0;color:#69756b;font-size:11.5px;line-height:1.65}
.bk-budget-side{min-width:0}
.bk-budget-form label{display:block;margin-bottom:6px;color:#3e5449;font-size:11.5px;font-weight:700;letter-spacing:.04em}
.bk-budget-inputrow{display:flex;align-items:center;gap:6px}
.bk-budget-inputrow>span{color:#5a685e;font-family:Georgia,serif;font-size:15px}
.bk-budget-inputrow input{flex:1;min-width:0;height:37px;padding:7px 10px;border:1px solid rgba(35,51,45,.18);border-radius:9px;background:rgba(255,252,245,.82);color:#23332d;font:inherit;font-size:13px;font-variant-numeric:tabular-nums;outline:none}
.bk-budget-inputrow input:focus{border-color:#739784;box-shadow:0 0 0 3px rgba(115,151,132,.15)}
.bk-budget-inputrow input::placeholder{color:#98a097}
.bk-budget-inputrow button{height:37px;padding:0 15px;border:1px solid #1f4a3d;border-radius:9px;background:#1f4a3d;color:#fffdf7;font-size:12.5px;font-weight:700;cursor:pointer}
.bk-budget-inputrow button:hover:not(:disabled){background:#15372d}
.bk-budget-inputrow button:disabled,.bk-budget-inputrow input:disabled{opacity:.55;cursor:wait}
.bk-budget-msg{margin-top:6px;color:#315f4e;font-size:11.5px;line-height:1.6}
.bk-budget-msg-bad{color:#9a4934}
.bk-budget-log{grid-column:1/-1;display:flex;align-items:center;flex-wrap:wrap;gap:6px 7px;padding-top:12px;border-top:1px solid rgba(35,51,45,.09)}
.bk-budget-log-title{margin-right:3px;color:#738076;font-size:10.5px;font-weight:700;letter-spacing:.08em}
.bk-budget-attempt{padding:2px 8px;border-radius:99px;background:rgba(255,252,245,.58);border:1px solid rgba(35,51,45,.09);color:#55675d;font-size:10.5px;font-variant-numeric:tabular-nums}
.bk-budget-attempt[data-status="failed"]{color:#8e533e;border-color:rgba(165,84,62,.18);background:rgba(248,229,220,.55)}
.bk-import-file{display:none}
.bk-import-trigger{color:#1f4a3d;border-color:rgba(31,74,61,.3);background:rgba(255,252,245,.74);font-weight:600}
.bk-import-trigger:hover:not(:disabled){color:#fffdf7;border-color:#1f4a3d;background:#1f4a3d}
.bk-import-preview{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:16px 24px;margin:0 0 20px;padding:18px 20px;border:1px solid rgba(180,123,69,.32);border-radius:16px;background:linear-gradient(125deg,rgba(255,251,242,.96),rgba(247,238,219,.86));box-shadow:0 9px 24px rgba(74,57,32,.07)}
.bk-import-info{min-width:0}
.bk-import-kicker{margin:0;color:#8a623d;font-size:10.5px;font-weight:750;letter-spacing:.14em}
.bk-import-title{margin:4px 0 0;color:#2a3931;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:19px;font-weight:700;line-height:1.45;overflow-wrap:anywhere}
.bk-import-meta{margin:3px 0 0;color:#67756a;font-size:11.5px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.bk-import-excerpt{margin:9px 0 0;padding:9px 12px;border-left:2px solid rgba(180,123,69,.48);border-radius:0 8px 8px 0;background:rgba(255,253,247,.58);color:#46544b;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:13px;line-height:1.8;overflow-wrap:anywhere}
.bk-import-actions{display:flex;flex-direction:column;gap:7px;min-width:128px}
.bk-rec[data-delivery="failed"] .bk-rec-hint{color:#8e4c37}
.bk-book-actions{display:flex;flex-direction:column;align-items:stretch;gap:6px;margin-top:15px}
.bk-book-actions .bk-book-open{margin-top:0}
.bk-book-remove{align-self:center;padding:3px 10px;border:1px solid transparent;border-radius:8px;background:transparent;color:#85776a;font-size:11.5px;line-height:1.6;cursor:pointer}
.bk-book-remove:hover:not(:disabled){color:#8d3e2d;background:rgba(165,84,62,.08);border-color:rgba(165,84,62,.16)}
.bk-book-remove:disabled{opacity:.5;cursor:wait}
.bk-trash-trigger{font-weight:600}
.bk-trash-count{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:17px;padding:0 4px;border-radius:99px;background:#b47b45;color:#fffdf7;font-size:10px;font-weight:700;line-height:1}
.bk-pager{display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:7px;margin:22px 0 0;padding:11px 14px;border-top:1px solid rgba(35,51,45,.09)}
.bk-pager-info{margin:0 8px 0 0;color:#68756b;font-size:12px;font-variant-numeric:tabular-nums}
.bk-pager button{min-width:32px;height:32px;padding:4px 10px;border:1px solid transparent;border-radius:9px;background:transparent;color:#53645a;font-size:12px;cursor:pointer}
.bk-pager button:hover:not(:disabled){border-color:rgba(31,74,61,.2);background:rgba(255,250,241,.75);color:#1f4a3d}
.bk-pager button[aria-current="page"]{color:#fffdf7;background:#1f4a3d;border-color:#1f4a3d;font-weight:700}
.bk-pager button:disabled{opacity:.35;cursor:default}
.bk-trash-panel{margin:0 0 22px;padding:18px 20px;border:1px solid rgba(180,123,69,.28);border-radius:16px;background:linear-gradient(125deg,rgba(255,251,242,.95),rgba(244,235,219,.84));box-shadow:0 8px 24px rgba(74,57,32,.055)}
.bk-trash-head{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:10px 16px}
.bk-trash-heading{min-width:0}
.bk-trash-title{margin:0;color:#2a3931;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:19px;line-height:1.4}
.bk-trash-sub{margin:4px 0 0;color:#66746a;font-size:12px;line-height:1.7}
.bk-trash-head-actions{display:flex;align-items:center;flex-wrap:wrap;gap:7px}
.bk-trash-list{display:grid;gap:8px;margin-top:13px}
.bk-trash-item{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:10px 16px;padding:12px 14px;border:1px solid rgba(35,51,45,.09);border-radius:12px;background:rgba(255,253,247,.66)}
.bk-trash-item-title{margin:0;color:#2a3931;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:15px;font-weight:700;line-height:1.5;overflow-wrap:anywhere}
.bk-trash-item-meta{margin:3px 0 0;color:#68756b;font-size:11.5px;line-height:1.7;overflow-wrap:anywhere}
.bk-trash-item-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px}
.bk-trash-item-actions .bk-btn{min-height:30px;padding:5px 11px;font-size:12px}
.bk-btn-danger{color:#fffaf3;background:#94513e;border-color:#94513e;box-shadow:0 4px 12px rgba(148,81,62,.16)}
.bk-btn-danger:hover:not(:disabled){background:#773d2d}
.bk-modal-backdrop{position:fixed;inset:0;z-index:50;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(28,39,34,.42);backdrop-filter:blur(3px)}
.bk-confirm{width:min(480px,100%);max-height:calc(100vh - 48px);overflow:auto;padding:25px 26px 23px;border:1px solid rgba(180,123,69,.28);border-radius:20px;background:linear-gradient(145deg,#fffdf7,#fbf4e7);box-shadow:0 28px 80px rgba(21,30,26,.28);color:#23332d}
.bk-confirm-kicker{margin:0 0 5px;color:#996b46;font-size:11px;font-weight:700;letter-spacing:.12em}
.bk-confirm-title{margin:0;color:#2a3931;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:24px;line-height:1.5;overflow-wrap:anywhere}
.bk-confirm-text{margin:10px 0 0;color:#4d5b52;font-size:13.5px;line-height:1.9}
.bk-confirm-note{margin:12px 0 0;padding:10px 12px;border-radius:10px;background:rgba(224,236,228,.65);color:#365347;font-size:12px;line-height:1.8}
.bk-confirm-note[data-danger="true"]{background:rgba(248,229,220,.8);color:#7e4131}
.bk-confirm-actions{display:flex;justify-content:flex-end;flex-wrap:wrap;gap:8px;margin-top:19px}
.bk-wish-lede{margin:0 0 17px;color:#75695d;font-size:13px;line-height:1.9}
.bk-wishes{display:grid;gap:14px}
.bk-wish{padding:18px 20px;border:1px solid rgba(180,123,69,.24);border-radius:16px;background:linear-gradient(135deg,rgba(255,252,245,.96),rgba(250,244,232,.86));box-shadow:0 6px 22px rgba(96,64,32,.045)}
.bk-wish[data-status="withdrawn"]{border-style:dashed;background:rgba(241,237,228,.68);box-shadow:none}
.bk-wish[data-status="fulfilled"]{border-color:rgba(72,131,105,.3);background:linear-gradient(135deg,rgba(249,255,249,.97),rgba(232,243,234,.83))}
.bk-wish-top{display:flex;align-items:flex-start;justify-content:space-between;gap:14px}
.bk-wish-heading{min-width:0}
.bk-wish-title{margin:0;color:#2a3931;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:20px;line-height:1.45;overflow-wrap:anywhere}
.bk-wish-time{display:block;margin-top:4px;color:#94887b;font-size:11px;line-height:1.7}
.bk-wish-badge{flex:0 0 auto;display:inline-flex;align-items:center;padding:4px 9px;border:1px solid rgba(170,138,97,.24);border-radius:999px;background:rgba(255,250,236,.9);color:#7b6045;font-size:11px;font-weight:650;line-height:1.5;white-space:nowrap}
.bk-wish-badge[data-status="awaiting_owner"]{background:#fff0db;border-color:rgba(194,132,73,.3);color:#965b28}
.bk-wish-badge[data-status="accepted"]{background:#e9f4ed;border-color:rgba(71,128,102,.28);color:#2e6a53}
.bk-wish-badge[data-status="deferred"]{background:#f1ecf0;border-color:rgba(125,101,118,.24);color:#6e5868}
.bk-wish-badge[data-status="fulfilled"]{background:#dff1e6;border-color:rgba(61,131,98,.32);color:#216847}
.bk-wish-badge[data-status="withdrawn"]{background:#eeebe5;border-color:rgba(130,120,108,.22);color:#756f66}
.bk-wish-source{margin:9px 0 0;color:#817466;font-size:12px;line-height:1.8;overflow-wrap:anywhere}
.bk-wish-source a{color:#6f5a42;text-decoration:underline;text-underline-offset:2px}
.bk-wish-reason{margin:12px 0 0;padding:9px 12px;border-left:2px solid rgba(181,131,86,.48);border-radius:0 9px 9px 0;background:rgba(255,250,241,.72);color:#544c43;font-size:13px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere}
.bk-wish-reason small{display:block;margin-bottom:3px;color:#9a7650;font-size:10px;font-weight:700;letter-spacing:.08em}
.bk-wish-owner{margin-top:15px;padding-top:14px;border-top:1px dashed rgba(166,130,91,.28)}
.bk-wish-reply-label{display:block;margin-bottom:6px;color:#6e5540;font-size:12px;font-weight:650}
.bk-wish-textarea,.bk-wish-input{box-sizing:border-box;width:100%;border:1px solid rgba(153,117,80,.28);border-radius:10px;background:rgba(255,253,248,.95);color:#34433b;font:inherit;font-size:13px;line-height:1.75;outline:none;transition:border-color .15s,box-shadow .15s}
.bk-wish-textarea{padding:9px 11px;min-height:64px;resize:vertical}
.bk-wish-input{padding:8px 11px}
.bk-wish-textarea:focus,.bk-wish-input:focus{border-color:rgba(83,132,109,.65);box-shadow:0 0 0 3px rgba(91,144,119,.11)}
.bk-wish-textarea::placeholder,.bk-wish-input::placeholder{color:#a59a8e}
.bk-wish-actions{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin-top:10px}
.bk-wish-actions .bk-btn{padding:6px 11px;min-height:34px;font-size:12px}
.bk-wish-help{color:#8b7c6e;font-size:11px;line-height:1.7}
.bk-wish-attach{margin-top:13px;padding:12px 13px;border:1px solid rgba(155,119,81,.18);border-radius:12px;background:rgba(253,248,237,.7)}
.bk-wish-attach h4{margin:0 0 7px;color:#6f5640;font-size:12px;font-weight:700}
.bk-wish-attach-local{display:flex;align-items:center;flex-wrap:wrap;gap:8px}
.bk-wish-attach-github{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin-top:9px}
.bk-wish-attach-github .bk-wish-input{flex:1 1 250px;min-width:0}
.bk-wish-error{margin:9px 0 0;padding:8px 10px;border-radius:9px;background:#f9e9df;color:#864a36;font-size:12px;line-height:1.8;overflow-wrap:anywhere}
.bk-wish-attached{margin-top:13px;padding:11px 13px;border:1px solid rgba(64,131,99,.22);border-radius:12px;background:rgba(231,245,235,.72);color:#2d5e4a;font-size:12.5px;line-height:1.85}
.bk-wish-attached b{font-weight:700}
.bk-wish-attached[data-available="false"]{border-color:rgba(161,125,92,.25);background:rgba(247,238,226,.8);color:#765d49}
.bk-wish-archive{margin-top:17px;border-top:1px dashed rgba(155,122,88,.28);padding-top:13px;color:#7e7368}
.bk-wish-archive summary{cursor:pointer;font-size:12px;font-weight:650;line-height:1.8;user-select:none}
.bk-wish-archive-list{display:grid;gap:10px;margin-top:11px}
.bk-wish-archive .bk-wish{padding:14px 16px;background:rgba(245,241,232,.72);box-shadow:none}
.bk-wish-archive .bk-wish-title{font-size:17px}
.bk-wish-arch-head{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px}
.bk-wish-arch-head .bk-btn{padding:5px 10px;min-height:32px;font-size:12px}
.bk-wish-empty{padding:25px 17px;text-align:center}
.bk-wish-empty p{margin:5px auto 0;color:#887b6d;font-size:12px;line-height:1.9}
.bk-inline-notes{display:block;width:fit-content;max-width:100%;margin:9px 0 17px;padding:0;border:1px solid rgba(154,118,79,.22);border-radius:12px;background:rgba(250,241,223,.72);color:#5d5144;font-family:"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;font-size:12px;line-height:1.75;letter-spacing:0;text-align:left;white-space:normal;box-shadow:0 4px 12px rgba(80,61,35,.045)}
.bk-inline-notes[data-note-kind="annotation"]{border-color:rgba(162,113,76,.27);background:rgba(250,235,216,.7)}
.bk-inline-notes[data-note-kind="reflection"]{border-color:rgba(80,113,98,.23);background:rgba(232,240,228,.65)}
.bk-inline-notes summary{display:flex;align-items:center;gap:7px;padding:5px 12px;border-radius:11px;color:#755538;font-size:11.5px;font-weight:650;letter-spacing:.025em;cursor:pointer;list-style:none;user-select:none}
.bk-inline-notes[data-note-kind="reflection"] summary{color:#365a4b}
.bk-inline-notes summary::-webkit-details-marker{display:none}
.bk-inline-notes summary::before{content:"▸";font-size:10px;line-height:1;opacity:.72;transition:transform .15s}
.bk-inline-notes[open] summary::before{transform:rotate(90deg)}
.bk-inline-notes summary:hover{background:rgba(180,123,69,.07)}
.bk-inline-notes summary:focus-visible{outline:3px solid rgba(180,123,69,.62);outline-offset:2px}
.bk-inline-notes[open]{width:min(100%,680px);padding-bottom:9px;box-shadow:0 8px 20px rgba(80,61,35,.07)}
.bk-inline-notes[open] summary{border-bottom:1px dashed rgba(129,101,69,.2);border-radius:11px 11px 0 0}
.bk-inline-notes-list{display:grid;gap:8px;padding:9px 14px 0}
.bk-inline-notes-label{margin:0;color:#8a6f52;font-size:10.5px;font-weight:650;letter-spacing:.09em}
.bk-inline-notes[data-note-kind="reflection"] .bk-inline-notes-label{color:#567565}
.bk-inline-note{margin:0;color:#463d34;font-family:"Songti SC","STSong","Noto Serif CJK SC","Noto Serif SC","Source Han Serif SC",SimSun,serif;font-size:14px;line-height:1.9;white-space:pre-wrap;overflow-wrap:anywhere}
.bk-inline-note+.bk-inline-note{padding-top:8px;border-top:1px dotted rgba(126,103,76,.19)}
.bk-journal-count{flex:none;color:#68776c;font-size:12px;white-space:nowrap}
.bk-journal{margin:0;border:1px solid rgba(91,73,44,.14);border-radius:16px;background:linear-gradient(150deg,rgba(255,252,244,.8),rgba(248,241,228,.68));box-shadow:0 10px 26px rgba(61,48,26,.045);overflow:hidden}
.bk-journal>summary{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:15px 19px;color:#304b40;font-size:13.5px;font-weight:700;letter-spacing:.025em;cursor:pointer;list-style:none;user-select:none}
.bk-journal>summary::-webkit-details-marker{display:none}
.bk-journal>summary::before{content:"▸";margin-right:1px;color:#9b6d43;font-size:11px;transition:transform .15s}
.bk-journal>summary:hover{background:rgba(180,123,69,.055)}
.bk-journal>summary:focus-visible{outline:3px solid rgba(180,123,69,.62);outline-offset:-3px}
.bk-journal[open]>summary::before{transform:rotate(90deg)}
.bk-journal>summary .bk-journal-summary-label{flex:1;min-width:0}
.bk-journal[open]>summary{border-bottom:1px solid rgba(129,101,69,.16)}
.bk-journal-body{padding:6px 19px 19px}
.bk-journal-intro{margin:10px 0 17px;color:#68746a;font-size:12px;line-height:1.75}
.bk-journal-book+.bk-journal-book{margin-top:21px;padding-top:19px;border-top:1px solid rgba(129,101,69,.15)}
.bk-journal-bookhead{display:flex;align-items:center;flex-wrap:wrap;gap:5px 10px;margin:0 0 10px}
.bk-journal-bookhead h3{margin:0;color:#2b4238;font-family:"Songti SC","STSong","Noto Serif CJK SC",SimSun,serif;font-size:17px;font-weight:700;letter-spacing:.025em}
.bk-journal-away{padding:2px 7px;border:1px solid rgba(164,124,80,.24);border-radius:99px;color:#8b633f;background:rgba(250,237,216,.62);font-size:10.5px;line-height:1.6}
.bk-journal-note{margin:0;padding:13px 15px;border:1px solid rgba(108,88,60,.12);border-radius:12px;background:rgba(255,252,245,.68)}
.bk-journal-note+.bk-journal-note{margin-top:10px}
.bk-journal-note[data-note-kind="reflection"]{border-left:3px solid rgba(93,133,113,.56)}
.bk-journal-note[data-note-kind="annotation"]{border-left:3px solid rgba(186,132,84,.65)}
.bk-journal-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 9px;margin:0 0 8px;color:#788077;font-size:10.5px;letter-spacing:.02em}
.bk-journal-kind{padding:2px 7px;border-radius:99px;background:rgba(31,74,61,.075);color:#35584a;font-weight:700;letter-spacing:.07em}
.bk-journal-note[data-note-kind="annotation"] .bk-journal-kind{background:rgba(160,108,65,.1);color:#7d5230}
.bk-journal-anchor{margin:0 0 8px;padding:8px 10px;border-radius:8px;background:rgba(244,235,217,.56);color:#645847;font-family:"Songti SC","STSong","SimSun",serif;font-size:12.5px;line-height:1.8;white-space:pre-wrap;overflow-wrap:anywhere}
.bk-journal-anchor span{display:block;margin-bottom:2px;color:#8a7357;font-family:"Segoe UI","PingFang SC","Microsoft YaHei UI",sans-serif;font-size:10px;font-weight:650;letter-spacing:.08em}
.bk-journal-quote{margin:-3px 0 8px;color:#826b55;font-size:11.5px;line-height:1.7}
.bk-journal-bodytext{margin:0;color:#302e29;font-family:"Songti SC","STSong","Noto Serif CJK SC","Noto Serif SC","Source Han Serif SC",SimSun,serif;font-size:15px;line-height:1.95;white-space:pre-wrap;overflow-wrap:anywhere}
.bk-journal-owner{margin:8px 0 0;color:#8a8b80;font-size:10.5px;letter-spacing:.025em}
.bk-journal-empty h3{font-size:17px}
.bk-journal-empty p{margin:5px auto 0}
@media(max-width:680px){.bk-journal-body{padding:5px 12px 14px}.bk-journal>summary{padding:13px 14px}.bk-journal-note{padding:12px 12px}.bk-inline-notes[open]{width:100%}}
@media(max-width:680px){.bk-wish{padding:15px 14px}.bk-wish-top{flex-direction:column;gap:8px}.bk-wish-attach-github{align-items:stretch}.bk-wish-attach-github .bk-btn{justify-content:center}.bk-wish-arch-head{align-items:flex-start}}
@media(max-width:680px){.bk-import-preview{grid-template-columns:1fr;gap:13px}.bk-import-actions{flex-direction:row;flex-wrap:wrap;min-width:0}.bk-head-side{flex-direction:row;flex-wrap:wrap;justify-content:flex-end}.bk-trash-item{grid-template-columns:1fr}.bk-trash-item-actions{justify-content:flex-start}.bk-confirm{padding:21px 19px 19px}.bk-confirm-actions .bk-btn{flex:1 1 auto}}
@media(max-width:820px){.bk-budget{grid-template-columns:1fr;gap:15px}.bk-shell{padding:28px 22px 36px}.bk-hero{grid-template-columns:1fr;align-items:start;gap:20px;padding-bottom:26px}.bk-reading{min-width:0;width:100%;margin:0}.bk-rec{grid-template-columns:1fr;gap:13px}.bk-rec-actions{flex-direction:row;flex-wrap:wrap;justify-content:flex-start;min-width:0}.bk-section-head{align-items:flex-start}.bk-head-side{flex-direction:column;align-items:flex-end;gap:5px}}
@media(max-width:540px){.bk-shell{padding:23px 15px 30px}.bk-title{font-size:clamp(3.4rem,20vw,4.8rem)}.bk-section-head{flex-direction:column;gap:8px}.bk-head-side{flex-direction:row;align-items:center;justify-content:space-between;width:100%}.bk-shelf{grid-template-columns:1fr}.bk-rec{padding:17px 15px}.bk-btn{min-height:38px;flex:1}.bk-h2{font-size:1.45rem}}
@media(max-width:540px){.bk-reader-shell{padding:20px 13px 26px}.bk-reader-top{gap:8px}.bk-reader-title{font-size:1.35rem}.bk-reader-action{padding:6px 9px;min-height:34px}.bk-reader-book{padding:26px 20px;border-radius:14px;min-height:360px}.bk-reader-controls{gap:8px;padding:10px 9px}.bk-reader-pagebtn{min-width:68px;padding:6px 8px}.bk-reader-readout{font-size:10px}.bk-reader-hint{align-items:flex-start}.bk-book-open{width:100%}}
@media(max-width:680px){.bk-import-preview{grid-template-columns:1fr;gap:13px}.bk-import-actions{flex-direction:row;flex-wrap:wrap;min-width:0}.bk-head-side{flex-direction:row;flex-wrap:wrap;justify-content:flex-end}}
@media(max-width:540px){.bk-head-side{justify-content:flex-start}.bk-import-preview{padding:15px 14px}}
@media(prefers-reduced-motion:reduce){.bk-root *,.bk-root *::before,.bk-root *::after{animation-duration:.001ms!important;transition-duration:.001ms!important}}
`;

    const BOOK_STATUS = { unread: '还没翻开', reading: '正在读', finished: '读完了', changed: '原书变过', unreadable: '暂时打不开', unavailable: '暂时打不开' };
    const REC_STATUS = { awaiting_response: '等她表态', interested: '她说感兴趣', not_interested: '她暂时不想看', approved: '你已同意', declined: '你没有同意', revoked: '你撤回了同意' };
    const REC_PRIORITY = { interested: 0, awaiting_response: 1, approved: 2, not_interested: 3, revoked: 4, declined: 5 };

    function apiUrl(path) { return API + '/' + path; }
    async function apiGet(path) {
      let response;
      try { response = await fetch(apiUrl(path), { headers: { Accept: 'application/json' }, cache: 'no-store' }); }
      catch (_) { throw new Error('连不上本机书柜服务。请确认插件还在运行。'); }
      let payload;
      try { payload = await response.json(); } catch (_) { throw new Error('书柜返回了看不懂的响应。'); }
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error?.message || '书柜请求失败（' + response.status + '）。');
      return payload.data;
    }
    async function apiPost(path, body = {}) {
      let response;
      try {
        response = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
      } catch (_) { throw new Error('连不上本机书柜服务，这次操作没有完成。'); }
      let payload;
      try { payload = await response.json(); } catch (_) { throw new Error('书柜返回了看不懂的响应，这次操作是否完成不确定；请刷新后再看。'); }
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error?.message || '书柜请求失败（' + response.status + '）。');
      return payload.data;
    }
    async function apiPostBinary(path, bytes) {
      let response;
      try {
        response = await fetch(apiUrl(path), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', Accept: 'application/json' }, body: bytes, cache: 'no-store' });
      } catch (_) { throw new Error('连不上本机书柜服务，这个文件没有传进去。'); }
      let payload;
      try { payload = await response.json(); } catch (_) { throw new Error('书柜返回了看不懂的响应，这次导入是否完成不确定；请刷新书架后再看。'); }
      if (!response.ok || payload?.ok === false) throw new Error(payload?.error?.message || '本机 TXT 导入失败（' + response.status + '）。');
      return payload.data;
    }
    function countTextChars(text) {
      let count = 0;
      for (let index = 0; index < text.length; index++) {
        const unit = text.charCodeAt(index);
        if (unit >= 0xD800 && unit <= 0xDBFF && index + 1 < text.length) {
          const next = text.charCodeAt(index + 1);
          if (next >= 0xDC00 && next <= 0xDFFF) index++;
        }
        count++;
      }
      return count;
    }
    function formatBytes(bytes) {
      if (bytes >= 1024 * 1024) return (bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1) + ' MB';
      if (bytes >= 1024) return (bytes / 1024).toFixed(bytes >= 100 * 1024 ? 0 : 1) + ' KB';
      return bytes + ' 字节';
    }
    function paginateShelf(books, page = 0, pageSize = SHELF_PAGE_SIZE) {
      const all = Array.isArray(books) ? books : [];
      const totalPages = Math.max(1, Math.ceil(all.length / pageSize));
      const requested = Number.isFinite(page) ? Math.trunc(page) : 0;
      const current = Math.max(0, Math.min(totalPages - 1, requested));
      const start = current * pageSize;
      const items = all.slice(start, start + pageSize);
      return { items, current, totalPages, start, end: start + items.length, totalBooks: all.length, pageSize };
    }
    function formatTrashTime(value) {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
    }

    function formatTime(value, withPrefix = false) {
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      const now = new Date();
      const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
      const prefix = withPrefix && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate() ? '今天 ' : '';
      return prefix + clock;
    }
    function formatClock(date) {
      return date ? date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }) : '';
    }
    function splitTitle(title) {
      const match = /^(.*?)（([^（）]*)）\s*(.*)$/.exec(title);
      if (!match) return { main: title, note: '' };
      return { main: (match[1] + match[3]).trim(), note: match[2].trim() };
    }
    function bookFoot(book, currentBookId) {
      const current = currentBookId === book.id;
      if (book.status === 'unread') return book.progress.totalChars === null ? '这本现在打不开。' : '她还没翻开这本。';
      if (book.status === 'reading') return current ? '书签停在她上次看的地方。' : '这本书的书签还留着，想读时能接着往下。';
      if (book.status === 'finished') return '这本已经读到最后一页。';
      if (book.status === 'changed') return '原书内容变过，旧书签还留着；她不会将错就读。';
      if (book.status === 'unreadable' || book.status === 'unavailable') return '现在打不开这本，进度不会被乱改。';
      return '';
    }
    function recHint(record) {
      const kind = record.reference.kind;
      const delivery = record.delivery;
      const githubTxt = kind === 'external-url' && record.transfer && record.transfer.supported === true;
      if (record.status === 'awaiting_response') return '她还没说想不想看。只有她表示感兴趣之后，你才能点同意。';
      if (record.status === 'interested') {
        if (kind === 'external-url') {
          if (!githubTxt) return '这个来源现在还不能加入书柜。第一版只收 GitHub 上单个公开 TXT 文件；可以先不答应。';
          if (delivery && delivery.state === 'failed') return '上次从 GitHub 入柜没成功：' + (delivery.error || '下载没有完成') + ' 可以再点同意重试；她现在还没拿到正文。';
          if (delivery && delivery.state === 'downloading') return '正在从 GitHub 下载并校验。成功后会出现在书架；现在还没有入柜。';
          return '她感兴趣了。点一次「同意并加入书柜」，书柜这时才会从 GitHub 下载、检查并存进本地书架。';
        }
        return kind === 'local-book' ? '她说愿意看看这本。点头只是表达你的赞成；这本原本就在书架上，她本来就能自由读。' : '她在等你点头。同意是记下你的允许，不代表她马上就会翻开；这条还没有可读正文，不会自动入柜。';
      }
      if (record.status === 'not_interested') return '先放着。她以后改主意时，这里会更新。';
      if (record.status === 'approved') {
        if (kind === 'external-url') {
          if (delivery && delivery.state === 'installed') return '已经从 GitHub 下载、校验并加入她的书架，共 ' + Number(delivery.chars || 0).toLocaleString('zh-CN') + ' 字。她可以自己决定什么时候翻开。';
          return '这是旧版本留下的同意：当时只记了允许，还没有下载正文。要真正入柜，需要重新推荐一次 GitHub TXT 链接。';
        }
        if (kind === 'title-only') return '已记下你的同意。这条推荐只有书名，还没有可读来源。';
        return '已记下你的赞成。这本原本就在她书架上，她可以随时读。';
      }
      if (record.status === 'declined') return '这条推荐你已回绝，她不会因为这条推荐获得新的阅读许可。';
      if (record.status === 'revoked') return '你收回了同意。之前的书签仍保留。';
      return '';
    }

    function BookCard({ book, index, shelf, onOpen, onDelete }) {
      const current = shelf.currentBookId === book.id;
      const parsed = splitTitle(book.title);
      const progress = book.progress;
      const percent = Number.isFinite(book.percent) ? Math.max(0, Math.min(100, book.percent)) : 0;
      const numbers = progress.totalChars === null ? '已读 ' + progress.charsRead.toLocaleString('zh-CN') + ' 字' : progress.charsRead.toLocaleString('zh-CN') + ' / ' + progress.totalChars.toLocaleString('zh-CN') + ' 字 · ' + percent + '%';
      return h('article', { className: 'bk-book' + (current ? ' bk-current' : ''), 'data-tone': String(index % 4), 'data-status': book.status },
        h('div', { className: 'bk-book-top' }, h('span', { className: 'bk-book-num' }, 'NO. ' + String(index + 1).padStart(2, '0')), h('span', { className: 'bk-chip', 'data-status': book.status }, BOOK_STATUS[book.status] || book.status)),
        h('h3', { className: 'bk-book-title', title: book.title }, parsed.main),
        h('p', { className: 'bk-book-sub' }, parsed.note || '\u00a0'),
        current ? h('span', { className: 'bk-current-flag' }, '当前在读') : null,
        h('div', { className: 'bk-progress-area' },
          h('div', { className: 'bk-progress-copy' }, h('span', null, '书签进度'), h('strong', null, numbers)),
          h('progress', { className: 'bk-progress', max: 100, value: percent, 'aria-label': parsed.main + ' 阅读进度 ' + percent + '%' })),
        h('p', { className: 'bk-book-foot' }, bookFoot(book, shelf.currentBookId)),
        h('div', { className: 'bk-book-actions' },
          h('button', { className: 'bk-book-open', type: 'button', disabled: book.progress.totalChars === null, onClick: () => onOpen(book), 'aria-label': '翻开《' + book.title + '》的原文' }, '翻开原文', h('span', { className: 'bk-book-open-arrow', 'aria-hidden': 'true' }, '→')),
          h('button', { className: 'bk-book-remove', type: 'button', onClick: () => { if (typeof onDelete === 'function') onDelete(book); }, 'aria-label': '把《' + book.title + '》移出书柜' }, '移出书柜…')));
    }

    function formatYuan(value) {
      const n = Number(value) || 0;
      if (n === 0) return '¥0.00';
      if (n < 0.01) return '¥' + n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
      return '¥' + n.toFixed(2);
    }

    function BudgetCard({ budget, onSave }) {
      const daily = budget.daily;
      const today = budget.today || {};
      const spent = Number(today.yuan) || 0;
      const over = daily !== null && spent >= daily;
      const stopped = over || budget.blocked === true;
      const percent = daily === null ? 0 : daily === 0 ? 100 : Math.min(100, Math.round(spent / daily * 100));
      const recent = Array.isArray(today.recent) ? today.recent.slice(0, 3) : [];
      const [draft, setDraft] = React.useState(daily == null ? '' : String(daily));
      const [message, setMessage] = React.useState('');
      const [saving, setSaving] = React.useState(false);
      async function save(event) {
        if (event && typeof event.preventDefault === 'function') event.preventDefault();
        if (saving || budget.available === false) return;
        const raw = String(draft).trim();
        const value = raw === '' ? null : Number(raw);
        if (value !== null && !(Number.isFinite(value) && value >= 0)) { setMessage('请填一个不小于 0 的数，或留空表示不限'); return; }
        setSaving(true);
        setMessage('');
        try {
          const done = await onSave(value);
          setDraft(value === null ? '' : String(value));
          setMessage(done || '已保存');
        } catch (error) { setMessage('保存失败：' + (error.message || error)); }
        finally { setSaving(false); }
      }
      const failedNote = (today.failedCalls || 0) > 0 ? ' · 未采用 ' + today.failedCalls + ' 次' : '';
      const missingNote = (today.unpricedCalls || 0) > 0 ? ' · ' + today.unpricedCalls + ' 次没回报用量，估算可能偏低' : '';
      return h('section', { className: 'bk-budget' + (stopped ? ' bk-budget-over' : ''), 'aria-label': '云端跟读预算', 'data-budget-state': stopped ? 'stopped' : 'active' },
        h('div', { className: 'bk-budget-main' },
          h('div', { className: 'bk-budget-head' }, h('span', { className: 'bk-budget-kicker' }, '云端跟读预算'), h('span', { className: 'bk-budget-state' }, budget.available === false ? '预算账暂不可用' : stopped ? '今日已到线 · 整理暂停' : '只计书柜后台')),
          h('div', { className: 'bk-budget-amount' }, h('strong', null, formatYuan(spent)), h('span', null, daily === null ? '· 今日估算，不限额' : '/ ¥' + Number(daily).toFixed(2) + ' 每天')),
          daily !== null ? h('div', { className: 'bk-budget-meter', role: 'progressbar', 'aria-label': '今日云端跟读预算使用比例', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }, h('i', { style: { width: percent + '%' } })) : null,
          h('p', { className: 'bk-budget-note' }, stopped ? '今日额度已到线：不再发起新的云端整理，原文阅读和书签照常。' : daily === null ? '留空就是不限额。每读一段最多发一次后台整理，到线后暂停，原文照常读。' : '到线后停止新的云端整理；正在回来的那一次可能让金额略超线，之后暂停。原文照常读。'),
          h('p', { className: 'bk-budget-small' }, '今天已发 ' + (today.calls || 0) + ' 次请求 · 成功记入 ' + (today.okCalls || 0) + ' 次' + failedNote + missingNote + '。只算书柜后台，正常聊天和翻原文不计入。')),
        h('div', { className: 'bk-budget-side' },
          h('form', { className: 'bk-budget-form', onSubmit: save },
            h('label', { htmlFor: 'bk-budget-daily' }, '每天额度（元）'),
            h('div', { className: 'bk-budget-inputrow' },
              h('span', { 'aria-hidden': 'true' }, '¥'),
              h('input', { id: 'bk-budget-daily', type: 'text', inputMode: 'decimal', placeholder: '留空不限，例如 1 或 5', value: draft, disabled: saving || budget.available === false, onChange: event => { setDraft(event.target.value); setMessage(''); } }),
              h('button', { type: 'submit', disabled: saving || budget.available === false }, saving ? '保存中…' : '保存'))),
          h('p', { className: 'bk-budget-small' }, '按 DeepSeek 官方价和北京峰谷估算，不是供应商账单。改额度不会补发或删掉待整理段。'),
          message ? h('div', { className: 'bk-budget-msg' + (/失败|请填/.test(message) ? ' bk-budget-msg-bad' : ''), role: 'status' }, message) : null,
          budget.warning ? h('div', { className: 'bk-budget-msg bk-budget-msg-bad', role: 'alert' }, budget.warning) : null),
        recent.length ? h('div', { className: 'bk-budget-log', 'aria-label': '今天最近的书柜云端请求' }, h('span', { className: 'bk-budget-log-title' }, '最近请求'),
          recent.map((item, index) => h('span', { key: item.at + '-' + index, className: 'bk-budget-attempt', 'data-status': item.status }, formatTime(item.at) + ' ' + (item.status === 'ok' ? '已整理' : '未采用') + ' ' + (item.yuan === null ? '用量未回报' : formatYuan(item.yuan))))) : null);
    }

    function OwnerReader({ view, onBack, onPage, onRefresh, notes = [] }) {
      const data = view.data;
      const loading = view.loading;
      const page = data?.page;
      const bookmark = data?.bookmark;
      const canPrev = Boolean(page && page.index > 0) && !loading;
      const canNext = Boolean(page && page.index + 1 < page.totalPages) && !loading;
      const percent = page ? (page.totalPages > 1 ? (page.index / (page.totalPages - 1)) * 100 : 100) : 0;
      const bookmarkPercent = bookmark && bookmark.status !== 'changed' && bookmark.totalChars > 0 ? Math.max(0, Math.min(100, bookmark.charsRead * 100 / bookmark.totalChars)) : null;
      const heading = splitTitle(data?.book?.title || view.book.title);
      const localMarker = bookmark && bookmark.offset !== null && page && page.startOffset < bookmark.offset && bookmark.offset <= page.endOffset;
      const passage = data ? buildReaderPassage(data, bookmark, notes) : { marked: false, nodes: [] };
      const bookmarkAway = bookmark && bookmark.status !== 'changed' && page && bookmark.pageIndex !== null && page.index !== bookmark.pageIndex;
      const noteText = bookmarkAway
        ? (bookmark.status === 'finished' ? '她的书签在全书结尾。' : '她的书签在另一页，停在她上次读到的地方。')
        : null;
      return h('div', { className: 'bk-reader-shell', 'data-bookcase-reader': 'root', 'aria-busy': loading ? 'true' : 'false' },
        h('header', { className: 'bk-reader-top' },
          h('div', { className: 'bk-reader-heading' },
            h('p', { className: 'bk-reader-kicker' }, '书柜原文 · 主人翻阅'),
            h('h1', { className: 'bk-reader-title', title: data?.book?.title || view.book.title }, heading.main, heading.note ? h('span', { className: 'bk-title-mark' }, ' · ' + heading.note) : null)),
          h('div', { className: 'bk-reader-actions' },
            h('button', { className: 'bk-reader-action', type: 'button', onClick: onRefresh, disabled: loading, 'aria-label': '刷新这一页原文和她的书签' }, '刷新'),
            h('button', { className: 'bk-reader-action', type: 'button', onClick: onBack }, '← 返回书架'))),
        h('p', { className: 'bk-reader-hint' }, h('span', { className: 'bk-reader-hint-dot', 'aria-hidden': 'true' }), '你只是在翻看原文；这里翻页不会改她的书签，也不会叫她读。'),
        bookmark && bookmark.status === 'changed' ? h('div', { className: 'bk-reader-warning', role: 'status' }, h('span', null, '原书内容变过，她的旧书签没有套到这份原文上；你可以照常翻看，这里不标她的位置。')) : null,
        view.error ? h('div', { className: 'bk-reader-error', role: 'alert' }, view.error) : null,
        h('article', { className: 'bk-reader-book', 'data-loading': loading ? 'true' : 'false', 'aria-label': '原文' },
          !data ? h('div', { className: 'bk-reader-loading' }, loading ? '正在翻开原文…' : '这一页还没有打开。')
            : passage.marked ? h('div', { className: 'bk-reader-text' }, passage.nodes)
              : data.text ? h('p', { className: 'bk-reader-text' }, data.text) : h('div', { className: 'bk-reader-loading' }, '这本没有正文。')),
        data ? h('div', { className: 'bk-reader-controls', role: 'navigation', 'aria-label': '原文翻页' },
          h('button', { className: 'bk-reader-pagebtn', type: 'button', disabled: !canPrev, onClick: () => onPage(page.index - 1), 'aria-label': '上一页' }, '← 上一页'),
          h('div', { className: 'bk-reader-meter' },
            h('div', { className: 'bk-reader-track', 'aria-hidden': 'true' },
              h('span', { className: 'bk-reader-fill', style: { width: percent + '%' } }),
              bookmarkPercent !== null ? h('span', { className: 'bk-reader-pin', style: { left: bookmarkPercent + '%' }, title: '她的伴读书签' }) : null),
            h('div', { className: 'bk-reader-readout' }, h('strong', { 'aria-live': 'polite' }, '第 ' + (page.index + 1) + ' / ' + page.totalPages + ' 页'), h('span', null, noteText || (bookmarkPercent !== null ? '橙签是她的最后停点' : bookmark && bookmark.status === 'changed' ? '旧书签不套到新原文' : '她还没有留下阅读书签'))),
            bookmarkAway ? h('button', { className: 'bk-reader-return', type: 'button', onClick: () => onPage(bookmark.pageIndex), disabled: loading }, bookmark.status === 'finished' ? '去全书结尾' : '回到她的书签') : null),
          h('button', { className: 'bk-reader-pagebtn', type: 'button', disabled: !canNext, onClick: () => onPage(page.index + 1), 'aria-label': '下一页' }, '下一页 →')) : null);
    }

    function RecordCard({ record, busy, runAction }) {
      const actions = [];
      const downloading = record.delivery?.state === 'downloading';
      const disabled = Boolean(busy[record.id]) || downloading;
      const githubTxt = record.reference.kind === 'external-url' && record.transfer?.supported === true;
      const installed = record.delivery?.state === 'installed';
      function button(action, label, className) {
        return h('button', { key: action, type: 'button', className: 'bk-btn ' + className, disabled, onClick: () => runAction(record, action) }, label);
      }
      if (record.status === 'interested') {
        if (record.reference.kind !== 'external-url') actions.push(button('approve', '同意她读', 'bk-btn-primary'));
        else if (githubTxt) actions.push(button('approve', disabled ? '正在下载并校验…' : '同意并加入书柜', 'bk-btn-primary'));
        actions.push(button('decline', '先不答应', 'bk-btn-ghost'));
      } else if (record.status === 'approved' && record.reference.kind !== 'external-url') actions.push(button('revoke', '撤回同意', 'bk-btn-outline'));
      else if (record.status === 'approved' && record.reference.kind === 'external-url' && !installed) actions.push(button('revoke', '撤回同意', 'bk-btn-outline'));
      else if (record.status === 'awaiting_response') actions.push(button('decline', '撤回推荐', 'bk-btn-quiet'));
      let source;
      if (record.reference.kind === 'external-url') source = [h('span', { key: 'l', className: 'bk-source-label' }, '来源'), h('a', { key: 'u', className: 'bk-source-url', href: record.reference.url, target: '_blank', rel: 'noopener noreferrer', title: '在新窗口打开这个链接；只有你同意后书柜才从 GitHub 下载' }, record.reference.url), githubTxt ? h('span', { key: 'g', className: 'bk-rec-time' }, '公开 GitHub TXT') : null];
      else if (record.reference.kind === 'local-book') source = [h('span', { key: 'l', className: 'bk-source-label' }, '来源'), h('span', { key: 'v' }, '本地书架上已有的书')];
      else source = [h('span', { key: 'l', className: 'bk-source-label' }, '来源'), h('span', { key: 'v' }, '只有书名 · 还没有可读来源')];
      let badge = REC_STATUS[record.status] || record.status;
      if (record.status === 'interested' && downloading) badge = '正在从 GitHub 入柜';
      else if (record.status === 'interested' && record.delivery?.state === 'failed') badge = '她说感兴趣 · 入柜失败';
      return h('article', { className: 'bk-rec' + (disabled ? ' bk-busy' : ''), 'data-status': record.status, 'data-id': record.id, 'data-delivery': record.delivery?.state || '' },
        h('div', { className: 'bk-rec-main' },
          h('div', { className: 'bk-rec-top' }, h('span', { className: 'bk-rec-badge' }, badge), h('span', { className: 'bk-rec-time' }, '你推荐于 ' + formatTime(record.recommendedAt, true))),
          h('h3', { className: 'bk-rec-title' }, record.title),
          h('p', { className: 'bk-rec-source' }, source),
          record.note ? h('blockquote', { className: 'bk-rec-note' }, record.note) : null,
          h('p', { className: 'bk-rec-hint' }, recHint(record))),
        actions.length ? h('div', { className: 'bk-rec-actions' }, actions) : null);
    }

    function ImportPreview({ selection, busy, onConfirm, onCancel }) {
      const forWish = Boolean(selection.wishId);
      return h('section', { className: 'bk-import-preview', 'data-for-wish': forWish ? selection.wishId : undefined, 'aria-label': forWish ? '给她的心愿附上本机 TXT 前预览' : '导入本机 TXT 前预览' },
        h('div', { className: 'bk-import-info' },
          h('p', { className: 'bk-import-kicker' }, forWish ? '附到她的心愿前看一眼 · 只在本机处理' : '加入书架前看一眼 · 只在本机处理'),
          h('h3', { className: 'bk-import-title' }, selection.title),
          h('p', { className: 'bk-import-meta' }, selection.fileName + ' · ' + formatBytes(selection.size) + ' · ' + Number(selection.chars).toLocaleString('zh-CN') + ' 字'),
          h('p', { className: 'bk-import-excerpt' }, selection.preview, selection.truncated ? ' …' : '')),
        h('div', { className: 'bk-import-actions' },
          h('button', { className: 'bk-btn bk-btn-primary', type: 'button', disabled: busy, onClick: onConfirm }, busy ? (forWish ? '正在附上…' : '正在保存…') : (forWish ? '确认附上并加入书架' : '确认加入书架')),
          h('button', { className: 'bk-btn bk-btn-ghost', type: 'button', disabled: busy, onClick: onCancel }, '取消')));
    }

    function ShelfPager({ page, onPage }) {
      if (!page || page.totalPages <= 1) return null;
      const numbers = Array.from({ length: page.totalPages }, (_, index) => index);
      return h('nav', { className: 'bk-pager', 'aria-label': '书架分页' },
        h('span', { className: 'bk-pager-info' }, '第 ' + (page.current + 1) + ' / ' + page.totalPages + ' 页 · 本页 ' + (page.start + 1) + '–' + page.end + '，共 ' + page.totalBooks + ' 本'),
        h('button', { type: 'button', disabled: page.current === 0, onClick: () => onPage(page.current - 1) }, '上一页'),
        numbers.map(index => h('button', { key: index, type: 'button', 'aria-current': index === page.current ? 'page' : undefined, 'aria-label': '第 ' + (index + 1) + ' 页', onClick: () => onPage(index) }, String(index + 1))),
        h('button', { type: 'button', disabled: page.current === page.totalPages - 1, onClick: () => onPage(page.current + 1) }, '下一页'));
    }

    function TrashPanel({ items, busy, onClose, onRestore, onPurge, onEmpty }) {
      const count = items.length;
      const closeDisabled = Object.entries(busy).some(([key, active]) => active && (key === 'trash-empty' || key.startsWith('restore:') || key.startsWith('purge:')));
      return h('section', { className: 'bk-trash-panel', 'aria-label': '书柜回收站', 'data-trash-count': count },
        h('div', { className: 'bk-trash-head' },
          h('div', { className: 'bk-trash-heading' },
            h('h3', { className: 'bk-trash-title' }, '书柜回收站 · ' + count + ' 本'),
            h('p', { className: 'bk-trash-sub' }, '这里只是从她的书架移走，还没有永久删。TXT 副本、书签和伴读记忆都留在这里，可以恢复；永久清空后不能再找回。')),
          h('div', { className: 'bk-trash-head-actions' },
            count > 0 ? h('button', { className: 'bk-btn bk-btn-outline', type: 'button', disabled: Boolean(busy['trash-empty']) || closeDisabled, onClick: onEmpty }, busy['trash-empty'] ? '正在清空…' : '清空回收站') : null,
            h('button', { className: 'bk-btn bk-btn-quiet', type: 'button', disabled: closeDisabled, onClick: onClose }, '收起'))),
        count ? h('div', { className: 'bk-trash-list' }, items.map(item => {
          const restoring = Boolean(busy['restore:' + item.id]);
          const purging = Boolean(busy['purge:' + item.id]);
          const bookmark = item.bookmark ? '书签：已读 ' + Number(item.bookmark.charsRead || 0).toLocaleString('zh-CN') + ' 字' : '书签：还没有读过';
          let memory = '伴读记忆：没有';
          if (item.memory) {
            const parts = [];
            if (item.memory.hadLedger) parts.push('有阅读账');
            if (item.memory.notes) parts.push(item.memory.notes + ' 段笔记');
            if (item.memory.pending) parts.push(item.memory.pending + ' 段待整理');
            memory = '伴读记忆：' + (parts.length ? parts.join('、') : '空记录');
          }
          return h('article', { className: 'bk-trash-item', key: item.id, 'data-trash-id': item.id },
            h('div', { className: 'bk-trash-item-copy' },
              h('h4', { className: 'bk-trash-item-title' }, item.title),
              h('p', { className: 'bk-trash-item-meta' }, formatTrashTime(item.trashedAt) + ' 移出 · ' + formatBytes(item.bytes) + ' · ' + item.fileName),
              h('p', { className: 'bk-trash-item-meta' }, bookmark + ' · ' + memory)),
            h('div', { className: 'bk-trash-item-actions' },
              h('button', { className: 'bk-btn bk-btn-primary', type: 'button', disabled: restoring || purging, onClick: () => onRestore(item) }, restoring ? '正在恢复…' : '恢复到书架'),
              h('button', { className: 'bk-btn bk-btn-outline', type: 'button', disabled: restoring || purging, onClick: () => onPurge(item) }, '永久删除…')));
        })) : h('div', { className: 'bk-empty', style: { marginTop: '12px', padding: '20px 16px' } }, h('p', null, '回收站是空的。从书架移出的藏书会先来到这里，不会马上消失。')));
    }

    function ConfirmDialog({ action, busy, onConfirm, onCancel }) {
      if (!action) return null;
      const danger = action.kind === 'purge' || action.kind === 'empty' || action.kind === 'clear-wishes';
      let kicker = '主人确认 · 移出藏书';
      let title = '';
      let message = '';
      let note = '';
      let confirmText = '确认移入回收站';
      let cancelText = '先不删';
      if (action.kind === 'trash') {
        title = '把《' + action.book.title + '》移进回收站？';
        message = '这本书会离开她的书架；书柜里的 TXT 副本、她的书签和这本书的伴读记忆会一起移进回收站。';
        note = '现在不会永久删，之后可以从回收站恢复。你最初导入的源 TXT 不会被碰。' + (action.wasCurrent ? '这是她当前在读的书：移走后她暂时没有当前书，不会自动替她换一本。' : '');
      } else if (action.kind === 'purge') {
        kicker = '主人确认 · 永久删除';
        title = '永久删除《' + action.item.title + '》？';
        message = '回收站里这本书的 TXT 副本、书签和伴读记忆会真正删除，无法恢复。';
        note = '已经花过的云端整理费用仍保留记账，不会退费；你最初导入的源 TXT 不会被碰。';
        confirmText = '永久删除';
      } else if (action.kind === 'empty') {
        kicker = '主人确认 · 永久清空';
        title = '永久清空回收站里的 ' + action.count + ' 本书？';
        message = '这些书的 TXT 副本、书签和伴读记忆会全部真正删除，无法恢复。';
        note = '已经花过的云端整理费用仍保留记账，不会退费；你最初导入的源 TXT 不会被碰。';
        confirmText = '永久清空';
      } else if (action.kind === 'clear-wishes') {
        kicker = '主人确认 · 清空撤愿灰卡';
        title = '清空这 ' + action.count + ' 张已撤愿的灰卡？';
        message = '她撤回的心愿、你留过的回复和这些灰卡记录会真正删除，无法恢复。';
        note = '不会改动任何藏书、书签、阅读账或费用；她以后仍可以重新许愿。';
        confirmText = '清空灰卡';
        cancelText = '先不清';
      }
      return h('div', { className: 'bk-modal-backdrop' },
        h('section', { className: 'bk-confirm', role: 'alertdialog', 'aria-modal': 'true', 'aria-labelledby': 'bk-confirm-title', 'data-confirm-kind': action.kind },
          h('p', { className: 'bk-confirm-kicker' }, kicker),
          h('h3', { className: 'bk-confirm-title', id: 'bk-confirm-title' }, title),
          h('p', { className: 'bk-confirm-text' }, message),
          h('p', { className: 'bk-confirm-note', 'data-danger': String(danger) }, note),
          h('div', { className: 'bk-confirm-actions' },
            h('button', { className: 'bk-btn bk-btn-ghost', type: 'button', disabled: Boolean(busy), onClick: onCancel }, cancelText),
            h('button', { className: 'bk-btn ' + (danger ? 'bk-btn-danger' : 'bk-btn-primary'), type: 'button', disabled: Boolean(busy), onClick: onConfirm }, busy ? '正在处理…' : confirmText))));
    }

    const WISH_STATUS_TEXT = {
      awaiting_owner: '等你看', accepted: '已经收下', deferred: '这次先放着',
      fulfilled: '已实现', withdrawn: '她已撤回',
    };

    function WishCard({ wish, draft, busy, importSelection, onDraft, onReply, onAttachLocal, onAttachGithub, onConfirmImport, onCancelImport }) {
      const id = wish.id;
      const saving = Boolean(busy['wish-respond:' + id]);
      const downloading = Boolean(busy['wish-github:' + id]) || (wish.delivery?.kind === 'github-txt' && wish.delivery.state === 'downloading');
      const isActive = ['awaiting_owner', 'accepted', 'deferred'].includes(wish.status);
      const isFulfilled = wish.status === 'fulfilled';
      const isWithdrawn = wish.status === 'withdrawn';
      const attached = isFulfilled ? wish.attached : null;
      const draftReply = draft && draft.reply !== undefined ? draft.reply : (wish.ownerReply || '');
      const defaultUrl = wish.delivery?.kind === 'github-txt' && wish.delivery.url ? wish.delivery.url
        : (/^https:\/\/(github\.com|raw\.githubusercontent\.com)\//i.test(wish.url) ? wish.url : '');
      const githubUrl = draft && draft.url !== undefined ? draft.url : defaultUrl;
      const failedDownload = wish.delivery?.kind === 'github-txt' && wish.delivery.state === 'failed';
      return h('article', { className: 'bk-wish', 'data-wish-id': id, 'data-status': wish.status },
        h('div', { className: 'bk-wish-top' },
          h('div', { className: 'bk-wish-heading' }, h('h3', { className: 'bk-wish-title' }, '《' + wish.title + '》'), h('span', { className: 'bk-wish-time' }, formatTrashTime(wish.createdAt) + ' 亲手写下的心愿')),
          h('span', { className: 'bk-wish-badge', 'data-status': wish.status }, WISH_STATUS_TEXT[wish.status] || wish.status)),
        h('p', { className: 'bk-wish-source' }, '她看到的来源：', h('a', { href: wish.url, target: '_blank', rel: 'noreferrer noopener' }, wish.url)),
        h('blockquote', { className: 'bk-wish-reason' }, h('small', null, '她自己写下的想读理由'), wish.reason),
        isWithdrawn ? (wish.ownerReply ? h('blockquote', { className: 'bk-wish-reason' }, h('small', null, '你当时留给她的话 · 只读'), wish.ownerReply) : null) : h('div', { className: 'bk-wish-owner' },
          h('label', { className: 'bk-wish-reply-label', htmlFor: 'bk-wish-reply-' + id }, isFulfilled ? '你留给她的话 · 已实现后仍可修改' : '你留给她的回应 · 可以留空，也可以以后再改'),
          h('textarea', { className: 'bk-wish-textarea', id: 'bk-wish-reply-' + id, rows: 2, maxLength: 1000, value: draftReply, placeholder: '写一句你想对她说的话…', disabled: saving, onChange: event => onDraft(id, { reply: event.target.value }) }),
          h('div', { className: 'bk-wish-actions' },
            h('button', { className: 'bk-btn bk-btn-primary', type: 'button', disabled: saving || Boolean(busy['wish-local:' + id]), onClick: () => onReply(wish, null) }, saving ? '正在保存…' : '保存回复'),
            isActive ? h('button', { className: 'bk-btn bk-btn-outline', type: 'button', disabled: saving || downloading || wish.status === 'accepted', onClick: () => onReply(wish, 'accepted') }, wish.status === 'accepted' ? '已先收下' : '先收下') : null,
            isActive ? h('button', { className: 'bk-btn bk-btn-quiet', type: 'button', disabled: saving || downloading || wish.status === 'deferred', onClick: () => onReply(wish, 'deferred') }, wish.status === 'deferred' ? '已标为先放着' : '这次先不找') : null),
          isActive ? h('p', { className: 'bk-wish-help', style: { margin: '8px 0 0' } }, '点收下或先放着时，会一起保存上面写的字。还没附书前可以改回来；她改了心愿内容会请你重新看。') : h('p', { className: 'bk-wish-help', style: { margin: '8px 0 0' } }, '心愿已实现，书和状态锁定；你留给她的字以后仍可以改。')),
        isActive ? h('div', { className: 'bk-wish-attach' },
          h('h4', null, '找到她能读的版本后，附回这张卡'),
          h('div', { className: 'bk-wish-attach-local' },
            h('button', { className: 'bk-btn bk-btn-outline', type: 'button', disabled: downloading || Boolean(busy.import) || Boolean(busy['wish-local:' + id]), onClick: () => onAttachLocal(wish) }, '选择本机 TXT 附上…'),
            h('span', { className: 'bk-wish-help' }, '先把文件读在本机预览，确认后才入柜。')),
          importSelection && importSelection.wishId === id ? h(ImportPreview, { selection: importSelection, busy: Boolean(busy.import), onConfirm: onConfirmImport, onCancel: onCancelImport }) : null,
          h('div', { className: 'bk-wish-attach-github' },
            h('input', { className: 'bk-wish-input', type: 'url', value: githubUrl, placeholder: '粘贴公开单个 GitHub TXT 的链接', 'aria-label': '给《' + wish.title + '》附上的 GitHub TXT 链接', disabled: downloading, onChange: event => onDraft(id, { url: event.target.value }) }),
            h('button', { className: 'bk-btn bk-btn-outline', type: 'button', disabled: downloading || Boolean(busy['wish-local:' + id]), onClick: () => onAttachGithub(wish) }, downloading ? '正在下载并校验…' : '附上并加入书柜')),
          h('p', { className: 'bk-wish-help', style: { margin: '7px 0 0' } }, '只同意下载这一份公开 GitHub 单文件 TXT。番茄、起点等普通网页仍然只留心愿，不会抓全文；附书不调用模型。'),
          failedDownload ? h('p', { className: 'bk-wish-error', role: 'alert' }, '上次没附成：' + (wish.delivery.error || '下载没有成功。') + ' 心愿和留言还在，可以改好链接再试。') : null) : null,
        attached ? h('div', { className: 'bk-wish-attached', 'data-kind': attached.kind, 'data-available': String(wish.bookAvailable !== false) },
          h('b', null, '已实现并入架：《' + attached.bookTitle + '》'),
          h('br'), (attached.kind === 'github-txt' ? '公开 GitHub 单文件 TXT' : '本机 TXT') + ' · ' + Number(attached.chars).toLocaleString('zh-CN') + ' 字 · 入架后是普通藏书，仍留在未读或她自己的原书签。',
          wish.bookAvailable === false ? h('p', { className: 'bk-wish-error', role: 'status' }, '这本书现在不在书架，可能被移进了回收站；心愿仍保留为已实现，恢复那本书后她就能接着读。') : null) : null);
    }

    function WishPanel({ wishes, busy, drafts, importSelection, onDraft, onReply, onAttachLocal, onAttachGithub, onClearWithdrawn, onConfirmImport, onCancelImport }) {
      const active = wishes.filter(item => ['awaiting_owner', 'accepted', 'deferred'].includes(item.status))
        .sort((a, b) => (({ awaiting_owner: 0, accepted: 1, deferred: 2 }[a.status] ?? 9) - ({ awaiting_owner: 0, accepted: 1, deferred: 2 }[b.status] ?? 9)) || (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0));
      const fulfilled = wishes.filter(item => item.status === 'fulfilled');
      const withdrawn = wishes.filter(item => item.status === 'withdrawn').sort((a, b) => (Date.parse(b.closedAt) || 0) - (Date.parse(a.closedAt) || 0));
      const common = { busy, drafts, importSelection, onDraft, onReply, onAttachLocal, onAttachGithub, onConfirmImport, onCancelImport };
      return h('section', { className: 'bk-section bk-wish-section', 'aria-labelledby': 'bk-wish-title' },
        h('div', { className: 'bk-section-head' },
          h('div', { className: 'bk-heading-main' }, h('span', { className: 'bk-section-num', 'aria-hidden': 'true' }, '02'), h('div', null, h('p', { className: 'bk-kicker' }, '她亲口说想读，书柜里还没有的'), h('h2', { className: 'bk-h2', id: 'bk-wish-title' }, '她的心愿'))),
          h('div', { className: 'bk-head-side' }, h('p', { className: 'bk-meta' }, active.length + ' 张还在等回应 · ' + fulfilled.length + ' 张已实现'))),
        h('p', { className: 'bk-wish-lede' }, '书名、来源链接和想读理由都由她自己写。普通读书网页只收心愿，不会自动抓成全文；你可以收下、先放着、留句话，或把合法的本机／公开 GitHub TXT 版本附回同一张卡。附书成功才叫实现，不会替她翻开，也不花云端整理费。'),
        active.length ? h('div', { className: 'bk-wishes', 'data-wish-group': 'active' }, active.map(wish => h(WishCard, { key: wish.id, wish, ...common, draft: drafts[wish.id] || {}, importSelection: importSelection && importSelection.wishId === wish.id ? importSelection : null }))) : null,
        fulfilled.length ? h('div', { className: 'bk-wishes', 'data-wish-group': 'fulfilled', style: fulfilled.length && active.length ? { marginTop: '14px' } : null }, fulfilled.map(wish => h(WishCard, { key: wish.id, wish, ...common, draft: drafts[wish.id] || {}, importSelection: null }))) : null,
        !active.length && !fulfilled.length && !withdrawn.length ? h('div', { className: 'bk-empty bk-wish-empty' }, h('h3', null, '她还没有写下心愿'), h('p', null, '她亲眼看到想读、但书柜里没有的书，可以自己写一张卡留在这里。普通网页只留线索，不会自动变成全文。')) : null,
        !active.length && fulfilled.length ? h('p', { className: 'bk-wish-help', style: { marginTop: '10px' } }, '现在没有等待回应的新心愿。') : null,
        withdrawn.length ? h('details', { className: 'bk-wish-archive', 'data-wish-group': 'withdrawn' },
          h('summary', null, '已撤愿的灰卡 · ' + withdrawn.length + ' 张（只读，最多保留最近 10 张）'),
          h('div', { className: 'bk-wish-arch-head', style: { marginTop: '10px' } }, h('span', { className: 'bk-wish-help' }, '她撤回后立刻不在待办里；这些只是灰卡历史。'), h('button', { className: 'bk-btn bk-btn-outline', type: 'button', disabled: Boolean(busy['wish-clear']), onClick: onClearWithdrawn }, busy['wish-clear'] ? '正在清空…' : '清空撤愿记录')),
          h('div', { className: 'bk-wish-archive-list' }, withdrawn.map(wish => h(WishCard, { key: wish.id, wish, ...common, draft: {}, importSelection: null })))) : null);
    }

    /** 原文页里的折叠入口：只露条数，点开才显示她自己的原话；没有输入框、编辑或删除入口。 */
    function renderInlineNotes(kind, notes) {
      if (!Array.isArray(notes) || !notes.length) return null;
      const annotation = kind === 'annotation';
      return h('details', { key: 'inline-' + kind, className: 'bk-inline-notes', 'data-note-kind': kind },
        h('summary', null, (annotation ? '她对这句的批注 · ' : '她读到这里的感想 · ') + notes.length + ' 条'),
        h('div', { className: 'bk-inline-notes-list' },
          h('p', { className: 'bk-inline-notes-label' }, annotation ? '她亲笔写给这句的话' : '她读到这里时亲笔写下的'),
          notes.map(note => h('p', { key: note.id, className: 'bk-inline-note' }, note.body))));
    }

    /** 把书签、感想和批注切成原文之间的只读位置；不改字、不改顺序，不把它们混成原书内容。 */
    function buildReaderPassage(data, bookmark, notes) {
      const text = typeof data?.text === 'string' ? data.text : '';
      const page = data?.page;
      if (!page) return { marked: false, nodes: text ? [text] : [] };
      const start = page.startOffset;
      const end = page.endOffset;
      const events = new Map();
      function add(offset, kind, note) {
        if (!Number.isInteger(offset) || offset <= start || offset > end) return;
        const cut = offset - start;
        if (cut < 0 || cut > end - start) return;
        if (!events.has(cut)) events.set(cut, { bookmark: false, annotation: [], reflection: [] });
        const event = events.get(cut);
        if (kind === 'bookmark') event.bookmark = true; else event[kind].push(note);
      }
      if (bookmark && bookmark.offset !== null && start < bookmark.offset && bookmark.offset <= end) add(bookmark.offset, 'bookmark', null);
      const validNotes = Array.isArray(notes) ? notes : [];
      if (data.version) {
        for (const note of validNotes) {
          if (!note || note.bookId !== data.book?.id || note.version !== data.version) continue;
          if (note.kind === 'reflection') add(note.endOffset, 'reflection', note);
          else if (note.kind === 'annotation') add(note.sentenceEnd, 'annotation', note);
        }
      }
      if (!events.size) return { marked: false, nodes: text ? [text] : [] };
      const nodes = [];
      let cursor = 0;
      for (const cut of [...events.keys()].sort((a, b) => a - b)) {
        if (cut > cursor) nodes.push(text.slice(cursor, cut));
        const event = events.get(cut);
        if (event.bookmark) {
          nodes.push(h('div', { key: 'mark', className: 'bk-ribbon', role: 'note', 'aria-label': bookmark.status === 'finished' ? '伴读书签：她读完了这本书' : '伴读书签：她最后读到这里' },
            h('span', { className: 'bk-ribbon-mark', 'aria-hidden': 'true' }),
            h('span', { className: 'bk-ribbon-copy' }, h('strong', null, bookmark.status === 'finished' ? '伴读书签 · 她读到了全书结尾' : '伴读书签 · 她最后读到了这里'), h('span', null, '已读 ' + bookmark.charsRead.toLocaleString('zh-CN') + ' / ' + bookmark.totalChars.toLocaleString('zh-CN') + ' 字' + (bookmark.updatedAt ? ' · ' + formatTime(bookmark.updatedAt, true) : '')))));
        }
        if (event.annotation.length) nodes.push(renderInlineNotes('annotation', event.annotation));
        if (event.reflection.length) nodes.push(renderInlineNotes('reflection', event.reflection));
        cursor = cut;
      }
      if (cursor < text.length) nodes.push(text.slice(cursor));
      return { marked: true, nodes };
    }

    /** 主人的「她的读书小记」：按原书收齐两种本人小记；已永久删书的也留在这里，全部只读。 */
    function JournalPanel({ notes }) {
      const list = Array.isArray(notes) ? notes.filter(note => note && note.id && note.bookId) : [];
      const byBook = new Map();
      for (const note of list) {
        if (!byBook.has(note.bookId)) byBook.set(note.bookId, { bookId: note.bookId, bookTitle: note.bookTitle || '没有留下书名的书', bookAvailable: note.bookAvailable !== false, notes: [], latest: 0 });
        const group = byBook.get(note.bookId);
        group.notes.push(note);
        if (note.bookAvailable === false) group.bookAvailable = false;
        group.latest = Math.max(group.latest, Date.parse(note.updatedAt || note.createdAt) || 0);
      }
      const groups = [...byBook.values()].sort((a, b) => b.latest - a.latest || a.bookTitle.localeCompare(b.bookTitle, 'zh-CN')).map(group => ({
        ...group, notes: group.notes.slice().sort((a, b) => (Date.parse(a.createdAt) - Date.parse(b.createdAt)) || a.id.localeCompare(b.id)),
      }));
      const header = h('div', { className: 'bk-section-head' },
        h('div', { className: 'bk-heading-main' }, h('span', { className: 'bk-section-num', 'aria-hidden': 'true' }, '04'), h('div', null, h('p', { className: 'bk-kicker' }, '她本人写下的，只留在本机'), h('h2', { className: 'bk-h2', id: 'bk-journal-title' }, '她的读书小记'))),
        h('p', { className: 'bk-journal-count' }, list.length ? list.length + ' 条 · 主人只读' : '还没有小记'));
      const bookSection = group => {
        const noteCards = group.notes.map(note => {
          const meta = h('div', { className: 'bk-journal-meta' },
            h('span', { className: 'bk-journal-kind' }, note.kind === 'reflection' ? '段末感想' : '句级批注'),
            h('span', null, '写于 ' + formatTrashTime(note.createdAt) + (note.updatedAt && note.updatedAt !== note.createdAt ? ' · 改于 ' + formatTrashTime(note.updatedAt) : '')));
          const anchor = note.kind === 'reflection'
            ? h('div', { className: 'bk-journal-anchor' }, h('span', null, '她读到的原文尾巴'), note.context)
            : h('div', null,
              h('div', { className: 'bk-journal-anchor' }, h('span', null, '钉住的原句'), note.sentenceText),
              note.quoteText && note.quoteText !== note.sentenceText ? h('p', { className: 'bk-journal-quote' }, '她当时摘出的原话：' + note.quoteText) : null);
          return h('article', { key: note.id, className: 'bk-journal-note', 'data-note-kind': note.kind, 'data-note-id': note.id },
            meta, anchor,
            h('p', { className: 'bk-journal-bodytext' }, note.body),
            h('p', { className: 'bk-journal-owner' }, '她自己写的 · 主人只读'));
        });
        const heading = h('div', { className: 'bk-journal-bookhead' }, h('h3', null, '《' + group.bookTitle + '》'),
          group.bookAvailable ? null : h('span', { className: 'bk-journal-away' }, '原书已不在书架 · 小记永久保留'));
        return h('section', { key: group.bookId, className: 'bk-journal-book', 'data-journal-book': group.bookId }, heading, noteCards);
      };
      const journal = list.length ? h('details', { className: 'bk-journal', 'data-notes-journal': 'root' },
        h('summary', null, h('span', { className: 'bk-journal-summary-label' }, '翻看她的感想和批注'), h('span', null, '只读')),
        h('div', { className: 'bk-journal-body' },
          h('p', { className: 'bk-journal-intro' }, '这里只收她自己写的段末感想和句级批注，按原书放好；钉住的原句也是原书的话，她的想法另写。原文仍留在书里。你可以读，不能代写、改或删。'),
          groups.map(bookSection)))
        : h('div', { className: 'bk-empty bk-journal-empty' }, h('h3', null, '这一页还空着'), h('p', null, '她读完一段若真有想留给自己的小念头，可能会写在这里。没写也没关系。'));
      return h('section', { className: 'bk-section bk-journal-section', 'aria-labelledby': 'bk-journal-title' }, header, journal);
    }

    function BookcasePanel() {
      const [shelf, setShelf] = React.useState(null);
      const [records, setRecords] = React.useState([]);
      const [budget, setBudget] = React.useState(null);
      const [trashItems, setTrashItems] = React.useState([]);
      const [wishes, setWishes] = React.useState([]);
      const [notes, setNotes] = React.useState([]);
      const [wishDrafts, setWishDrafts] = React.useState({});
      const [trashOpen, setTrashOpen] = React.useState(false);
      const [shelfPage, setShelfPage] = React.useState(0);
      const [confirmAction, setConfirmAction] = React.useState(null);
      const [notice, setNotice] = React.useState(null);
      const [busy, setBusy] = React.useState({});
      const [lastUpdated, setLastUpdated] = React.useState(null);
      const [readerView, setReaderView] = React.useState(null);
      const [importChoice, setImportChoice] = React.useState(null);
      const importInput = React.useRef(null);
      const importTarget = React.useRef(null);
      const alive = React.useRef(true);
      const fetching = React.useRef(false);
      const loadingNotice = React.useRef(null);
      const readerRequest = React.useRef(0);
      const rootRef = React.useRef(null);

      function notify(type, text, sticky = false) {
        if (loadingNotice.current) clearTimeout(loadingNotice.current);
        loadingNotice.current = null;
        setNotice({ type, text });
        if (!sticky) loadingNotice.current = setTimeout(() => { if (alive.current) setNotice(null); }, type === 'error' ? 6500 : 4800);
      }
      async function load(quiet = false) {
        if (fetching.current) return;
        fetching.current = true;
        if (!quiet) setBusy(previous => ({ ...previous, refresh: true }));
        try {
          const [nextShelf, nextRecords, nextBudget, nextTrash, nextWishes, nextNotes] = await Promise.all([apiGet('shelf'), apiGet('recommendations'), apiGet('budget'), apiGet('trash'), apiGet('wishes'), apiGet('notes')]);
          if (!alive.current) return;
          setShelf(nextShelf);
          setRecords(nextRecords);
          setBudget(nextBudget);
          setTrashItems(Array.isArray(nextTrash?.items) ? nextTrash.items : []);
          setWishes(Array.isArray(nextWishes) ? nextWishes : []);
          setNotes(Array.isArray(nextNotes) ? nextNotes : []);
          setLastUpdated(new Date());
          if (!quiet) setNotice(previous => previous?.type === 'error' ? null : previous);
        } catch (error) {
          if (alive.current && (!quiet || shelf === null)) notify('error', error.message || '书柜没有读出来。', true);
        } finally {
          fetching.current = false;
          if (alive.current && !quiet) setBusy(previous => { const next = { ...previous }; delete next.refresh; return next; });
        }
      }
      React.useEffect(() => {
        alive.current = true;
        load(false);
        const timer = setInterval(() => { if (!document.hidden) load(true); }, POLL_MS);
        const onVisible = () => { if (!document.hidden) load(true); };
        document.addEventListener('visibilitychange', onVisible);
        return () => { alive.current = false; clearInterval(timer); clearTimeout(loadingNotice.current); document.removeEventListener('visibilitychange', onVisible); };
      }, []);

      async function fetchReaderPage(book, page = null) {
        const token = ++readerRequest.current;
        setReaderView(previous => previous && previous.book.id === book.id
          ? { ...previous, loading: true, error: null }
          : { book, data: null, loading: true, error: null });
        try {
          const data = await apiGet('reading/' + encodeURIComponent(book.id) + (page === null ? '' : '?page=' + page));
          if (!alive.current || readerRequest.current !== token) return;
          setReaderView({ book: { id: data.book.id, title: data.book.title }, data, loading: false, error: null });
          if (rootRef.current && typeof rootRef.current.scrollTo === 'function') rootRef.current.scrollTo({ top: 0 });
        } catch (error) {
          if (!alive.current || readerRequest.current !== token) return;
          setReaderView(previous => previous ? { ...previous, loading: false, error: error.message || '这一页没有翻出来。' } : previous);
        }
      }
      function openBook(book) { fetchReaderPage(book, null); }
      function goToPage(index) {
        const current = readerView && readerView.data;
        if (!current || readerView.loading || index < 0 || index >= current.page.totalPages) return;
        fetchReaderPage(readerView.book, index);
      }
      function refreshReader() {
        if (!readerView) return;
        const current = readerView.data;
        fetchReaderPage(readerView.book, current ? current.page.index : null);
      }
      function backToShelf() {
        readerRequest.current++;
        setReaderView(null);
        if (rootRef.current && typeof rootRef.current.scrollTo === 'function') rootRef.current.scrollTo({ top: 0 });
        load(true);
      }
      function onRootKeyDown(event) {
        if (confirmAction) {
          if (event.key === 'Escape' && !Object.keys(busy).some(key => (key === 'trash-empty' || key === 'wish-clear' || key.startsWith('purge:') || key.startsWith('trash:') || key.startsWith('restore:')) && busy[key])) { event.preventDefault(); setConfirmAction(null); }
          return;
        }
        if (!readerView) return;
        if (event.key === 'Escape') { event.preventDefault(); backToShelf(); return; }
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        const tag = event.target && event.target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
        const data = readerView.data;
        if (!data || readerView.loading) return;
        if (event.key === 'ArrowLeft' && data.page.index > 0) { event.preventDefault(); goToPage(data.page.index - 1); }
        if (event.key === 'ArrowRight' && data.page.index + 1 < data.page.totalPages) { event.preventDefault(); goToPage(data.page.index + 1); }
      }
      async function saveBudget(value) {
        const updated = await apiPost('budget', { daily: value });
        if (!alive.current) return value === null ? '已改为不限额' : '额度已保存';
        setBudget(updated);
        return value === null ? '已改为不限额' : '已保存，每天最多 ¥' + Number(value).toFixed(2);
      }
      function goShelfPage(next) {
        const target = Math.max(0, Math.min(pagination.totalPages - 1, next));
        setShelfPage(target);
        if (rootRef.current && typeof rootRef.current.scrollTo === 'function') rootRef.current.scrollTo({ top: 0 });
      }
      function chooseImportFile() {
        if (busy.import) return;
        importTarget.current = null;
        if (importInput.current && typeof importInput.current.click === 'function') importInput.current.click();
      }
      function chooseWishFile(wish) {
        if (!wish || busy.import || busy['wish-github:' + wish.id] || wish.delivery?.state === 'downloading') return;
        importTarget.current = wish.id;
        if (importInput.current && typeof importInput.current.click === 'function') importInput.current.click();
      }
      async function onImportFile(event) {
        const input = event.target;
        const file = input && input.files && input.files[0];
        const wishId = importTarget.current || null;
        importTarget.current = null;
        if (input) input.value = '';
        if (!file) return;
        if (!/\.txt$/i.test(file.name)) { notify('error', '本机导入只收 .txt 文件，这个文件没有读进来。', true); return; }
        if (!file.size) { notify('error', '这个 TXT 是空的，没有可读正文，不能加入书架。', true); return; }
        if (file.size > MAX_IMPORT_BYTES) { notify('error', '这个文件超过 32 MB 单本上限，没有读进来。', true); return; }
        let normalized;
        try {
          const decoded = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
          normalized = (decoded.charCodeAt(0) === 0xFEFF ? decoded.slice(1) : decoded).replace(/\r\n?/g, '\n');
        } catch (_) {
          if (alive.current) notify('error', '这个文件不是有效的 UTF-8 TXT，可能用了别的编码或其实是别的文件；没有加入书架。', true);
          return;
        }
        if (!alive.current) return;
        if (!normalized.trim()) { notify('error', '这个 TXT 里只有空白，没有可读正文，不能加入书架。', true); return; }
        if (/[\u0000-\u0008\u000B\u000E-\u001F\u007F]/u.test(normalized)) { notify('error', '这个文件夹着二进制或控制字符，不像是普通 TXT；没有加入书架。', true); return; }
        const flat = normalized.slice(0, 700).replace(/\s+/gu, ' ').trim();
        const preview = [...flat].slice(0, IMPORT_PREVIEW_CHARS).join('');
        setImportChoice({ file, fileName: file.name, title: file.name.replace(/\.txt$/i, ''), size: file.size, chars: countTextChars(normalized), preview, truncated: normalized.length > 700 || [...flat].length > IMPORT_PREVIEW_CHARS, ...(wishId ? { wishId } : {}) });
      }
      function cancelImport() { if (!busy.import) setImportChoice(null); }
      async function confirmImport() {
        if (!importChoice || busy.import) return;
        const choice = importChoice;
        const wishId = choice.wishId || null;
        const keys = ['import', ...(wishId ? ['wish-local:' + wishId] : [])];
        setBusy(previous => ({ ...previous, ...Object.fromEntries(keys.map(key => [key, true])) }));
        try {
          const bytes = await choice.file.arrayBuffer();
          if (wishId) {
            const result = await apiPostBinary('wishes/' + encodeURIComponent(wishId) + '/attach-local?filename=' + encodeURIComponent(choice.fileName), bytes);
            if (!alive.current) return;
            setImportChoice(null);
            const updatedWish = result.wish;
            setWishes(previous => previous.map(item => item.id === updatedWish.id ? { ...item, ...updatedWish, bookAvailable: true } : item));
            setWishDrafts(previous => { const next = { ...previous }; delete next[wishId]; return next; });
            notify('success', '已把《' + result.book.title + '》作为可读版本附到她的心愿卡《' + updatedWish.title + '》，心愿实现了，共 ' + Number(result.chars).toLocaleString('zh-CN') + ' 字。书留在书架上，不会替她自动翻开，也没有调用模型。');
          } else {
            const result = await apiPostBinary('import?filename=' + encodeURIComponent(choice.fileName), bytes);
            if (!alive.current) return;
            setImportChoice(null);
            notify('success', '已把《' + result.book.title + '》加入书架，共 ' + Number(result.chars).toLocaleString('zh-CN') + ' 字。没有改她的当前书或书签。');
          }
          await load(true);
        } catch (error) { if (alive.current) notify('error', error.message || (wishId ? '这个 TXT 没有附到心愿卡，心愿还在。' : '这个 TXT 没有导入成功。'), true); }
        finally { if (alive.current) setBusy(previous => { const next = { ...previous }; for (const key of keys) delete next[key]; return next; }); }
      }
      async function toggleReading() {
        if (!shelf || busy['reading-toggle']) return;
        setBusy(previous => ({ ...previous, 'reading-toggle': true }));
        try {
          const result = await apiPost('reading-enabled', { enabled: !shelf.enabled });
          if (!alive.current) return;
          setShelf(current => current ? { ...current, enabled: result.enabled } : current);
          notify(result.enabled ? 'success' : 'info', result.enabled ? '读书已打开。她下次想看书时，可以接着书签往下读。' : '读书已关。她能看书架，但拿不到正文；书签和推荐都不会丢。');
        } catch (error) { if (alive.current) notify('error', error.message || '开关没有改成。', true); }
        finally { if (alive.current) setBusy(previous => { const next = { ...previous }; delete next['reading-toggle']; return next; }); }
      }
      async function runAction(record, action) {
        if (busy[record.id]) return;
        setBusy(previous => ({ ...previous, [record.id]: true }));
        try {
          const updated = await apiPost('recommendations/' + encodeURIComponent(record.id) + '/' + action, {});
          if (!alive.current) return;
          setRecords(previous => previous.map(item => item.id === record.id ? updated : item));
          let message;
          if (action === 'approve' && updated.delivery?.state === 'installed') message = '已从 GitHub 下载并校验《' + updated.title + '》，加入书架，共 ' + Number(updated.delivery.chars).toLocaleString('zh-CN') + ' 字。她的书签没动，什么时候翻开由她自己决定。';
          else if (action === 'approve') message = '已同意《' + updated.title + '》。她可以自己决定什么时候接着读。';
          else if (action === 'decline') message = record.status === 'awaiting_response' ? '已撤回给她的推荐《' + updated.title + '》。' : '你已回绝《' + updated.title + '》的推荐。';
          else message = '已撤回对《' + updated.title + '》的同意。她之后不能继续读这本，书签仍然保留。';
          notify('success', message);
        } catch (error) { if (alive.current) notify('error', error.message || '这次操作没有完成。', true); }
        finally { if (alive.current) setBusy(previous => { const next = { ...previous }; delete next[record.id]; return next; }); }
      }

      function askDelete(book) {
        if (!book || busy['trash:' + book.id]) return;
        setConfirmAction({ kind: 'trash', book, wasCurrent: shelf?.currentBookId === book.id });
      }
      function askPurge(item) {
        if (!item || busy['purge:' + item.id]) return;
        setConfirmAction({ kind: 'purge', item });
      }
      function askEmpty() {
        if (!trashItems.length || busy['trash-empty']) return;
        setConfirmAction({ kind: 'empty', count: trashItems.length });
      }
      async function restoreFromTrash(item) {
        const key = 'restore:' + item.id;
        if (busy[key]) return;
        setBusy(previous => ({ ...previous, [key]: true }));
        try {
          const result = await apiPost('trash/' + encodeURIComponent(item.id) + '/restore', {});
          if (!alive.current) return;
          let message = '已把《' + result.title + '》恢复到书架。';
          if (result.bookmarkRestored || result.memoryRestored) message += '她原来的书签和伴读记忆也按移走时一起回来了。';
          notify('success', message);
          await load(true);
        } catch (error) { if (alive.current) notify('error', error.message || '这本书暂时没有恢复成功，回收站里的副本还在。', true); }
        finally { if (alive.current) setBusy(previous => { const next = { ...previous }; delete next[key]; return next; }); }
      }
      async function confirmTrashAction() {
        const action = confirmAction;
        if (!action) return;
        const key = action.kind === 'trash' ? 'trash:' + action.book.id : action.kind === 'purge' ? 'purge:' + action.item.id : action.kind === 'clear-wishes' ? 'wish-clear' : 'trash-empty';
        if (busy[key]) return;
        setBusy(previous => ({ ...previous, [key]: true }));
        try {
          let message;
          if (action.kind === 'trash') {
            const result = await apiPost('books/trash', { bookId: action.book.id, confirm: true });
            message = '已把《' + result.record.title + '》移进回收站。TXT 副本、书签和伴读记忆都留在这里，可以恢复。' + (result.clearedCurrent ? ' 她暂时没有当前在读的书，没有替她换一本。' : '');
          } else if (action.kind === 'purge') {
            const result = await apiPost('trash/' + encodeURIComponent(action.item.id) + '/purge', { confirm: true });
            message = '已永久删除《' + result.title + '》的 TXT 副本、书签和伴读记忆。已经花过的云端费用仍保留记账。';
          } else if (action.kind === 'clear-wishes') {
            const result = await apiPost('wishes/clear-withdrawn', { confirm: true });
            message = '已清空 ' + result.removed + ' 张已撤愿的灰卡。她的藏书、书签和费用都没有动；以后还能重新许愿。';
          } else {
            const result = await apiPost('trash/empty', { confirm: true });
            message = '已永久清空回收站里的 ' + result.removed + ' 本书。已经花过的云端费用仍保留记账。';
          }
          if (!alive.current) return;
          setConfirmAction(null);
          notify('success', message);
          await load(true);
        } catch (error) { if (alive.current) notify('error', error.message || '这次操作没有完成，刷新后再看状态。', true); }
        finally { if (alive.current) setBusy(previous => { const next = { ...previous }; delete next[key]; return next; }); }
      }

      function updateWishDraft(id, patch) {
        setWishDrafts(previous => ({ ...previous, [id]: { ...(previous[id] || {}), ...patch } }));
      }
      function clearWishDraftField(id, field) {
        setWishDrafts(previous => {
          if (!previous[id] || previous[id][field] === undefined) return previous;
          const next = { ...previous };
          const entry = { ...next[id] };
          delete entry[field];
          if (Object.keys(entry).length) next[id] = entry; else delete next[id];
          return next;
        });
      }
      function removeWishDraft(id) {
        setWishDrafts(previous => { if (!previous[id]) return previous; const next = { ...previous }; delete next[id]; return next; });
      }
      function replaceWish(updated) {
        setWishes(previous => previous.map(item => item.id === updated.id ? { ...item, ...updated } : item));
      }
      function wishReplyText(wish, status = null) {
        const draft = wishDrafts[wish.id] || {};
        return draft.reply !== undefined ? draft.reply : (wish.ownerReply || '');
      }
      async function respondWish(wish, status = null) {
        const key = 'wish-respond:' + wish.id;
        if (!wish || busy[key]) return;
        const reply = wishReplyText(wish, status);
        const payload = { reply };
        if (status) payload.status = status;
        setBusy(previous => ({ ...previous, [key]: true }));
        try {
          const updated = await apiPost('wishes/' + encodeURIComponent(wish.id) + '/respond', payload);
          if (!alive.current) return;
          replaceWish(updated);
          clearWishDraftField(wish.id, 'reply');
          let message;
          if (status === 'accepted') message = '已先收下《' + updated.title + '》的心愿。' + (updated.ownerReply ? '你的留言也一起留在卡上了。' : '') + '她下次查看自己的心愿时能看到。';
          else if (status === 'deferred') message = '已把《' + updated.title + '》标成这次先放着。' + (updated.ownerReply ? '你的留言也一起留在卡上了。' : '') + '她下次查看自己的心愿时能看到。';
          else if (updated.ownerReply) message = '给《' + updated.title + '》的留言已经保存，她下次查看自己的心愿时能看到。';
          else message = '已清空给《' + updated.title + '》的留言；心愿的状态没有改。';
          notify('success', message);
          await load(true);
        } catch (error) { if (alive.current) notify('error', error.message || '这次回应没有保存成功，心愿没有变。', true); }
        finally { if (alive.current) setBusy(previous => { const next = { ...previous }; delete next[key]; return next; }); }
      }
      async function attachWishGithub(wish) {
        const key = 'wish-github:' + wish.id;
        if (!wish || busy[key] || busy['wish-local:' + wish.id]) return;
        const draft = wishDrafts[wish.id] || {};
        const defaultUrl = wish.delivery?.kind === 'github-txt' && wish.delivery.url ? wish.delivery.url : (/^https:\/\/(github\.com|raw\.githubusercontent\.com)\//i.test(wish.url) ? wish.url : '');
        const url = String(draft.url !== undefined ? draft.url : defaultUrl).trim();
        if (!url) { notify('error', '先粘贴你要附上的那份公开 GitHub 单个 TXT 链接；心愿没有变。', true); return; }
        setBusy(previous => ({ ...previous, [key]: true }));
        try {
          const updated = await apiPost('wishes/' + encodeURIComponent(wish.id) + '/attach-github', { url });
          if (!alive.current) return;
          replaceWish({ ...updated, bookAvailable: true });
          removeWishDraft(wish.id);
          notify('success', '已把《' + updated.attached.bookTitle + '》附到《' + updated.title + '》的心愿卡，心愿实现了，共 ' + Number(updated.attached.chars).toLocaleString('zh-CN') + ' 字。书已经入架，不会替她自动翻开，也没有调用模型。');
          await load(true);
        } catch (error) {
          if (alive.current) { notify('error', error.message || '这个版本没有附成，心愿和留言还在，可以重试。', true); await load(true); }
        } finally { if (alive.current) setBusy(previous => { const next = { ...previous }; delete next[key]; return next; }); }
      }
      function askClearWishes() {
        const count = wishes.filter(item => item.status === 'withdrawn').length;
        if (!count || busy['wish-clear']) return;
        setConfirmAction({ kind: 'clear-wishes', count });
      }

      const enabled = shelf ? shelf.enabled : true;
      const sorted = [...records].sort((a, b) => ((REC_PRIORITY[a.status] ?? 99) - (REC_PRIORITY[b.status] ?? 99)) || ((Date.parse(b.recommendedAt) || 0) - (Date.parse(a.recommendedAt) || 0)));
      const opened = shelf ? shelf.books.filter(book => book.progress.charsRead > 0).length : 0;
      const pagination = paginateShelf(shelf ? shelf.books : [], shelfPage);
      const shelfMeta = !shelf ? '正在打开书柜…' : shelf.books.length ? shelf.books.length + ' 本藏书 · ' + opened + ' 本已翻开' + (pagination.totalPages > 1 ? ' · 第 ' + (pagination.current + 1) + '/' + pagination.totalPages + ' 页' : '') : '书架上还没有书';
      const readingHint = !shelf ? '正在读取书柜状态…' : enabled ? '书柜开着，她可以接着上次读。' : '读书暂时关着：她能看书架，但拿不到正文。';
      const confirmKey = confirmAction ? (confirmAction.kind === 'trash' ? 'trash:' + confirmAction.book.id : confirmAction.kind === 'purge' ? 'purge:' + confirmAction.item.id : confirmAction.kind === 'clear-wishes' ? 'wish-clear' : 'trash-empty') : null;
      const confirmBusy = confirmKey ? Boolean(busy[confirmKey]) : false;

      return h('div', { className: 'bk-root', 'data-bookcase-panel': 'root', ref: rootRef, onKeyDown: onRootKeyDown },
        h('style', null, CSS),
        h('input', { id: 'bk-import-file', ref: importInput, className: 'bk-import-file', type: 'file', accept: '.txt,text/plain', tabIndex: -1, 'aria-label': '选择本机 TXT 文件', onChange: onImportFile }),
        readerView ? h(OwnerReader, { view: readerView, notes, onBack: backToShelf, onPage: goToPage, onRefresh: refreshReader })
          : h('div', { className: 'bk-shell' },
          h('header', { className: 'bk-hero' },
            h('div', { className: 'bk-brand' },
              h('p', { className: 'bk-eyebrow' }, h('span', { className: 'bk-eyebrow-line', 'aria-hidden': 'true' }), '她的私人书架'),
              h('h1', { className: 'bk-title' }, '书柜', h('span', { className: 'bk-title-mark' }, '。')),
              h('p', { className: 'bk-lede' }, '她挑想读的段落，书签自己记住。', h('br'), h('span', { className: 'bk-lede-soft' }, '要不要把她想读的新书递过去，由你点头。'))),
            h('aside', { className: 'bk-reading' + (!enabled && shelf ? ' bk-off' : ''), 'aria-label': '阅读总开关' },
              h('div', { className: 'bk-reading-copy' }, h('p', { className: 'bk-control-label' }, '让她自己翻书'), h('p', { className: 'bk-control-hint' }, readingHint)),
              h('button', { className: 'bk-switch', type: 'button', role: 'switch', 'aria-checked': String(enabled), 'aria-label': '让她自己翻书', disabled: !shelf || Boolean(busy['reading-toggle']), onClick: toggleReading },
                h('span', { className: 'bk-switch-track' }, h('span', { className: 'bk-switch-knob' }))))),
          budget ? h(BudgetCard, { budget, onSave: saveBudget }) : null,
          notice ? h('div', { className: 'bk-notice bk-notice-' + notice.type, role: 'status', 'aria-live': 'polite' }, notice.text) : null,
          h('section', { className: 'bk-section', 'aria-labelledby': 'bk-shelf-title' },
            h('div', { className: 'bk-section-head' },
              h('div', { className: 'bk-heading-main' }, h('span', { className: 'bk-section-num', 'aria-hidden': 'true' }, '01'), h('div', null, h('p', { className: 'bk-kicker' }, '她的书签，停在哪一页'), h('h2', { className: 'bk-h2', id: 'bk-shelf-title' }, '她的书架'))),
              h('div', { className: 'bk-head-side' }, h('p', { className: 'bk-meta' }, shelfMeta),
                h('button', { className: 'bk-refresh bk-import-trigger', type: 'button', disabled: Boolean(busy.import) || !shelf, onClick: chooseImportFile, title: '只在本机读取，不调用模型；选好文件后先预览再确认' },
                  h('svg', { viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, h('path', { d: 'M12 15V4' }), h('path', { d: 'm7.5 8.5 4.5-4.5 4.5 4.5' }), h('path', { d: 'M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4' })), h('span', null, busy.import ? '正在保存…' : '导入本机 TXT')),
                h('button', { className: 'bk-refresh bk-trash-trigger', type: 'button', onClick: () => setTrashOpen(open => !open), 'aria-expanded': String(trashOpen), title: '查看移出的藏书；普通删除先放这里，可以恢复' }, h('span', null, '回收站'), trashItems.length ? h('span', { className: 'bk-trash-count', 'aria-label': '回收站里有 ' + trashItems.length + ' 本' }, String(trashItems.length)) : null),
                h('button', { className: 'bk-refresh' + (busy.refresh ? ' bk-spinning' : ''), type: 'button', disabled: Boolean(busy.refresh), onClick: () => load(false) },
                  h('svg', { viewBox: '0 0 24 24', width: 15, height: 15, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, h('path', { d: 'M20 11a8 8 0 1 0-2.35 6.15' }), h('path', { d: 'M20 4v7h-7' })), h('span', null, '刷新')))),
            importChoice && !importChoice.wishId ? h(ImportPreview, { selection: importChoice, busy: Boolean(busy.import), onConfirm: confirmImport, onCancel: cancelImport }) : null,
            trashOpen ? h(TrashPanel, { items: trashItems, busy, onClose: () => setTrashOpen(false), onRestore: restoreFromTrash, onPurge: askPurge, onEmpty: askEmpty }) : null,
            !shelf ? h('div', { className: 'bk-empty' }, h('h3', null, '正在打开书柜…')) : !shelf.books.length ? h('div', { className: 'bk-empty' }, h('h3', null, '书架还是空的'), h('p', null, '用右上角「导入本机 TXT」选一本 UTF-8 文本，或直接把文件放进本地书库目录，刷新后就会出现在这里。')) : h('div', { className: 'bk-shelf-wrap' },
              h('div', { className: 'bk-shelf' }, pagination.items.map((book, offset) => h(BookCard, { key: book.id, book, index: pagination.start + offset, shelf, onOpen: openBook, onDelete: askDelete }))),
              h(ShelfPager, { page: pagination, onPage: goShelfPage }))),
          h(WishPanel, { wishes, busy, drafts: wishDrafts, importSelection: importChoice && importChoice.wishId ? importChoice : null, onDraft: updateWishDraft, onReply: respondWish, onAttachLocal: chooseWishFile, onAttachGithub: attachWishGithub, onClearWithdrawn: askClearWishes, onConfirmImport: confirmImport, onCancelImport: cancelImport }),
          h('section', { className: 'bk-section', 'aria-labelledby': 'bk-rec-title' },
            h('div', { className: 'bk-section-head' },
              h('div', { className: 'bk-heading-main' }, h('span', { className: 'bk-section-num', 'aria-hidden': 'true' }, '03'), h('div', null, h('p', { className: 'bk-kicker' }, '你递过去，她表态，你来决定'), h('h2', { className: 'bk-h2', id: 'bk-rec-title' }, '推荐收件箱'))),
              h('div', { className: 'bk-head-side' }, h('p', { className: 'bk-meta' }, '只有你能点同意'))),
            h('p', { className: 'bk-rec-lede' }, '在聊天里把书名和 GitHub 上单个公开 TXT 文件的链接发给她，附上你为什么想让她读。她记下并说感兴趣后，你点一次「同意并加入书柜」才会下载、校验并入库；其他读书网址现在只留作线索，不会自动抓全文。'),
            !shelf ? h('div', { className: 'bk-empty' }, h('h3', null, '正在打开书柜…')) : sorted.length ? h('div', { className: 'bk-recs' }, sorted.map(record => h(RecordCard, { key: record.id, record, busy, runAction }))) : h('div', { className: 'bk-empty' }, h('h3', null, '推荐收件箱还是空的'), h('p', null, '把想让她看的书发给她，再告诉她你为什么觉得她会喜欢。等她记下、表态，这里才会有需要你点头的事。'))),
          h(JournalPanel, { notes }),
          h('footer', { className: 'bk-colophon' }, h('p', null, '独立书柜 · 数据只留在这台电脑'), h('p', { 'aria-live': 'off' }, lastUpdated ? '最近刷新 ' + formatClock(lastUpdated) : ''))),
        confirmAction ? h(ConfirmDialog, { action: confirmAction, busy: confirmBusy, onConfirm: confirmTrashAction, onCancel: () => { if (!confirmBusy) setConfirmAction(null); } }) : null);
    }

    function BookcaseIcon({ size }) {
      const s = typeof size === 'number' && size > 0 ? size : 18;
      return h('svg', { width: s, height: s, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true', focusable: 'false' },
        h('path', { d: 'M5 4.8h8.7a3.2 3.2 0 0 1 3.2 3.2v11.2H8.2A3.2 3.2 0 0 1 5 16V4.8Z' }),
        h('path', { d: 'M5 16a3.2 3.2 0 0 1 3.2-3.2H17' }),
        h('path', { d: 'M8.6 8.5h4.7M8.6 11.4h3' }),
        h('path', { d: 'M19.2 3.2v3.1M17.65 4.75h3.1' }));
    }

    const inject = ['slots'];
    function apply(ctx) {
      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'bookcase' }, BookcasePanel));
      ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'bookcase', order: 31, label: '书柜' }, BookcaseIcon));
    }

    exports.apply = apply;
    exports.inject = inject;
    exports.BookcasePanel = BookcasePanel;
    exports.OwnerReader = OwnerReader;
    exports.JournalPanel = JournalPanel;
    exports.buildReaderPassage = buildReaderPassage;
    exports.BudgetCard = BudgetCard;
    exports.RecordCard = RecordCard;
    exports.ImportPreview = ImportPreview;
    exports.BookCard = BookCard;
    exports.ShelfPager = ShelfPager;
    exports.TrashPanel = TrashPanel;
    exports.ConfirmDialog = ConfirmDialog;
    exports.WishPanel = WishPanel;
    exports.WishCard = WishCard;
    exports.paginateShelf = paginateShelf;
    exports.SHELF_PAGE_SIZE = SHELF_PAGE_SIZE;
    exports.BookcaseIcon = BookcaseIcon;
    exports.API_BASE = API;
    return module.exports;
  },
});
