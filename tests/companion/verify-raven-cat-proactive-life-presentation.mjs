/** 日期输入、夏令时边界及稳定的碎片身份是产品行为，不锁定组件源码。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { loadTypeScriptModule } from '../helpers/load-typescript-module.mjs';

const calendar = loadTypeScriptModule('src/features/companion/presentation/proactiveLifeCalendar.ts');
const vm = loadTypeScriptModule('src/features/companion/presentation/proactiveLifeViewModel.ts');
const day = calendar.calendarDay(new Date(2026,10,1));
assert.equal(calendar.calendarDayKey(day),'2026-11-01');
assert.equal(calendar.calendarDayKey(calendar.parseCalendarDay('2028-02-29')),'2028-02-29');
for(const invalid of ['2026-02-29','2026-02-30','2026-13-01','2026-00-01','2026-11-00','tomorrow','2026-1-1']) assert.equal(calendar.parseCalendarDay(invalid),null);
assert.equal(calendar.calendarDayKey(calendar.parseCalendarDay('2026-12-31')+1),'2027-01-01');
const window = calendar.calendarWindow(day);
assert.equal(window.length,9);
assert.equal(window[4].key,'2026-11-01');
assert.equal(new Date(window[4].from).getHours(),0);
assert.equal(new Date(window[4].until).getHours(),0);
for(let offset=-1000;offset<1000;offset++){
  const choices=Array.from({length:9},(_,i)=>calendar.fragmentMaterialIndex(day+offset+i,14));
  assert.equal(new Set(choices).size,9,'任意九个相邻日期不得重复素材');
  for(const index of choices)assert.ok(index>=0 && index<14);
}
assert.equal(calendar.fragmentMaterialIndex(day,14),calendar.fragmentMaterialIndex(calendar.parseCalendarDay('2026-11-01'),14));
assert.equal(vm.proactiveLifeCompletionDispositionLabel('completed'),'已执行');
assert.equal(vm.proactiveLifeCompletionDispositionLabel('unexecuted'),'未执行');
assert.equal(vm.proactiveLifeCompletionDispositionLabel('interrupted',true),'AI 已响应 · 执行因故障中断');
assert.equal(vm.proactiveLifeCompletionDispositionLabel('failed'),'执行失误');
const local=new Date(2026,10,1,8,5);
assert.equal(vm.formatProactiveLifeClock(local.toISOString()),'08:05');
assert.equal(vm.formatProactiveLifeFullDateTime(local.toISOString()),'2026年11月1日 08:05');
assert.equal(vm.canCancelAISchedule({status:'scheduled',remindAt:'2026-11-02T00:00:00Z'},new Date('2026-11-01T00:00:00Z')),true);
assert.equal(vm.canCancelAISchedule({status:'consumed',remindAt:'2026-11-02T00:00:00Z'},new Date('2026-11-01T00:00:00Z')),false);
assert.notEqual(vm.resolveAIScheduleCommandErrorMessage('already_past'),vm.resolveAIScheduleCommandErrorMessage('not_found'));
const dailyRecurrence={frequency:'daily',timeZone:'Asia/Shanghai',hour:21,minute:0};
assert.equal(vm.proactiveLifeRecurrenceLabel(dailyRecurrence),'每天重复');
assert.equal(vm.proactiveLifeRecurrenceLabel({...dailyRecurrence,frequency:'weekly',weekdays:[1,3]}),'每周一、三重复');
assert.equal(vm.proactiveLifeRecurrenceLabel({...dailyRecurrence,frequency:'monthly',monthDay:31}),'每月 31 号重复');
const firstProjected={kind:'future',item:{sourceType:'ai_schedule',ownerAIId:'owner',sourceId:'same-rule',seriesId:'repeat-series',
  plannedAt:'2026-11-01T04:30:00.000Z',summary:'重复日程',recurrence:dailyRecurrence,isProjected:true}};
const secondProjected={...firstProjected,item:{...firstProjected.item,plannedAt:'2026-11-02T04:30:00.000Z'}};
assert.notEqual(vm.proactiveLifeCalendarItemKey(firstProjected),vm.proactiveLifeCalendarItemKey(secondProjected),'同一规则的不同期次不能共用列表身份');
assert.equal(vm.proactiveLifeCalendarItemKey(firstProjected),vm.proactiveLifeCalendarItemKey({kind:'future',item:{...firstProjected.item,sourceId:'next-real',isProjected:false}}),
  '实际生成同一期次后，列表身份保持不变');

const originalTZ=process.env.TZ;
process.env.TZ='America/New_York';
const spring=calendar.calendarDayRange(calendar.calendarDay(new Date(2026,2,8)));
const autumn=calendar.calendarDayRange(calendar.calendarDay(new Date(2026,10,1)));
assert.equal(Date.parse(spring.until)-Date.parse(spring.from),23*3600000);
assert.equal(Date.parse(autumn.until)-Date.parse(autumn.from),25*3600000);
if(originalTZ===undefined)delete process.env.TZ;else process.env.TZ=originalTZ;
console.log('时间碎片展示验证通过：输入、跨年、闰日、夏令时与相邻日期素材去重。');

const require = createRequire(import.meta.url);
const React = require('react');
const {act,create} = require('react-test-renderer');
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
function loadUI(file,dependencies){
  const source=fs.readFileSync(new URL('../../'+file,import.meta.url),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText;
  const module={exports:{}};
  new Function('require','module','exports',code)(name=>{
    if(name==='react' || name==='react/jsx-runtime')return require(name);
    assert.ok(Object.hasOwn(dependencies,name),`未提供测试依赖 ${name}`);
    const value=dependencies[name];return Object.hasOwn(value,'default')?{__esModule:true,...value}:value;
  },module,module.exports);
  return module.exports;
}

const gestures={};
const activeLoops=new Set();
const animations={
  default:{View:'AnimatedView'},
  cancelAnimation:value=>activeLoops.delete(value),
  runOnJS:fn=>fn,
  Easing:{linear:value=>value},
  useSharedValue:initial=>{
    const ref=React.useRef(null);
    if(ref.current===null){
      let current=initial;
      const cell={};
      Object.defineProperty(cell,'value',{get:()=>current,set:next=>{
        if(next && typeof next==='object' && Object.hasOwn(next,'loopTarget')){activeLoops.add(cell);current=next.loopTarget;}
        else{activeLoops.delete(cell);current=next;}
      }});
      ref.current=cell;
    }
    return ref.current;
  },
  useAnimatedStyle:fn=>fn(),
  withTiming:(value,options,done)=>{if(done)queueMicrotask(()=>done(true));return value;},
  withRepeat:value=>({loopTarget:value}),
  withSequence:(...values)=>values.at(-1),
};
const geometry=loadTypeScriptModule('src/features/companion/presentation/proactiveLifeArcGeometry.ts');
const {default:ArcLights}=loadUI('src/features/companion/presentation/ProactiveLifeArcLights.tsx',{
  'react-native':{View:'View'},'react-native-reanimated':animations,
  '@shared/theme':{useThemedStyles:()=>({})},
  './proactiveLifeArcGeometry':geometry,'./ProactiveLifeCalendarArc.styles':{},
});
let materialInstance=0;
function MaterialSurface({texture}){
  const instance=React.useRef(null);
  if(instance.current===null)instance.current=++materialInstance;
  return React.createElement('FragmentMaterial',{material:texture.id,instance:instance.current});
}
const {default:Arc}=loadUI('src/features/companion/presentation/ProactiveLifeCalendarArc.tsx',{
  'react-native':{Pressable:'Pressable',Text:'Text',View:'View'},
  'lucide-react-native':{ChevronLeft:'ChevronLeft',ChevronRight:'ChevronRight'},
  'react-native-gesture-handler':{
    GestureDetector:'GestureDetector',Gesture:{Pan:()=>{
      const gesture={};for(const name of ['enabled','activeOffsetX','failOffsetY','onStart','onUpdate','onEnd'])gesture[name]=value=>{gesture[name+'Value']=value;return gesture;};
      Object.assign(gestures,{current:gesture});return gesture;
    }},
  },
  'react-native-reanimated':animations,
  'react-native-svg':{default:'Svg',Defs:'Defs',LinearGradient:'LinearGradient',Path:'Path',Stop:'Stop'},
  '@shared/theme':{getThemeById:()=>({colors:{text:{primary:'#fff'}}}),useThemedStyles:()=>({})},
  './proactiveLifeCalendar':calendar,
  './proactiveLifeArcGeometry':geometry,'./ProactiveLifeArcLights':{default:ArcLights},
  './fragmentTextures':{FRAGMENT_TEXTURES:Array.from({length:14},(_,i)=>({id:String(i)}))},
  './FragmentMaterial':{default:MaterialSurface},'./ProactiveLifeCalendarArc.styles':{},
});
const selections=[];
let renderer;
await act(async()=>{renderer=create(React.createElement(Arc,{selectedDay:day,today:day,counts:[],onSelect:value=>selections.push(value),enabled:true,inViewport:true,reducedMotion:false}));});
await act(async()=>{renderer.root.findAllByType('View').find(node=>node.props.onLayout).props.onLayout({nativeEvent:{layout:{width:400}}});});
assert.ok(activeLoops.size>0 && activeLoops.size<=6,'只允许可见碎片与光点运行有界动画');
const decoration=renderer.root.findAllByType('View').find(node=>node.props.importantForAccessibility==='no-hide-descendants');
assert.equal(decoration.props.pointerEvents,'none','光点不遮挡日期手势');
assert.ok(decoration.findAllByType('AnimatedView').length<=20,'装饰图元保持固定预算');
function surfacesByDate(){
  return new Map(renderer.root.findAllByType('Pressable').flatMap(node=>{
    const surface=node.findAllByType('FragmentMaterial')[0];
    return surface?[[node.props.accessibilityLabel,{instance:surface.props.instance,material:surface.props.material}]]:[];
  }));
}
const beforePan=surfacesByDate();
await act(async()=>{gestures.current.onStartValue();gestures.current.onUpdateValue({translationX:-3*84});});
assert.deepEqual(selections,[],'拖动过程中不提交日期或读取日程');
const afterPan=surfacesByDate();
for(const [date,surface] of beforePan){
  if(afterPan.has(date))assert.deepEqual(afterPan.get(date),surface,'跨日时仍在窗口内的照片不得换源或重建蒙版');
}
await act(async()=>{gestures.current.onEndValue();});
assert.deepEqual(selections,[day+3],'停稳后提交目标日期');
assert.equal(renderer.root.findAllByType('FragmentMaterial').length,9);
const arcProps={selectedDay:day+3,today:day,counts:[],onSelect:value=>selections.push(value),enabled:true,inViewport:true,reducedMotion:true};
await act(async()=>{renderer.update(React.createElement(Arc,arcProps));});
assert.equal(activeLoops.size,0,'减少动态效果时停止装饰时钟');
for(const [date,surface] of afterPan)assert.deepEqual(surfacesByDate().get(date),surface,'停止光效不能重建日期照片');
await act(async()=>{renderer.update(React.createElement(Arc,{...arcProps,reducedMotion:false}));});
assert.ok(activeLoops.size>0 && activeLoops.size<=6);
await act(async()=>{renderer.update(React.createElement(Arc,{...arcProps,reducedMotion:false,inViewport:false}));});
assert.equal(activeLoops.size,0,'屏幕外停止装饰动画');
assert.equal(gestures.current.enabledValue,true,'可见范围只控制动效，不禁用日期手势');
await act(async()=>{renderer.update(React.createElement(Arc,{...arcProps,reducedMotion:false,enabled:false}));});
assert.equal(activeLoops.size,0,'失焦、后台或弹层停用弧线时停止光效');
await act(async()=>{renderer.unmount();});
assert.equal(activeLoops.size,0,'离开页面不留下装饰动画');

const pending=[];
let morePage={items:[],nextCursor:null};
const pagingInputs = [];
const {default:useCalendar}=loadUI('src/features/companion/presentation/useProactiveLifeCalendar.ts',{
  '../application/CompanionSettingsFacade':{loadCompanionProductState:async()=>({state:{desiredEnabled:true}})},
  '../application/ProactiveLifeReadQueries':{loadProactiveLifeCalendar:input=>new Promise(resolve=>pending.push({input,resolve})),listProactiveLifeDay:async input=>{pagingInputs.push(input);return morePage;}},
  './proactiveLifeCalendar':calendar,
  './proactiveLifeViewModel':vm,
});
let reading;
function Harness({selected,active=true,owner='owner'}){reading=useCalendar(selected,active,owner);return null;}
await act(async()=>{renderer=create(React.createElement(Harness,{selected:day}));});
assert.equal(pending.at(-1).input.ownerAIId,'owner','按所选身份读取日程');
await act(async()=>{renderer.update(React.createElement(Harness,{selected:day,owner:'other-owner'}));});
assert.equal(pending.at(-1).input.ownerAIId,'other-owner','AI 独立页按所选身份读取活动记录');
await act(async()=>{renderer.update(React.createElement(Harness,{selected:day+1,owner:'other-owner'}));});
const old=pending.find(request=>request.input.day.key===calendar.calendarDayKey(day));
const current=pending.find(request=>request.input.day.key===calendar.calendarDayKey(day+1));
const result={counts:[],page:{items:[],nextCursor:null}};
await act(async()=>{current.resolve({counts:[],page:{items:[firstProjected],nextCursor:{rank:1,at:firstProjected.item.plannedAt,sourceId:'same-rule'}}});});
assert.equal(reading.snapshot.day,day+1);
morePage={items:[secondProjected],nextCursor:null};
await act(async()=>{await reading.loadMore();});
assert.equal(reading.snapshot.items.length,2,'分页合并不能吞掉相同规则在另一时刻的期次');
await act(async()=>{old.resolve(result);});
assert.equal(reading.snapshot.day,day+1,'迟到的旧日期不能覆盖当前日期');
await act(async()=>{renderer.update(React.createElement(Harness,{selected:day+16,owner:'other-owner'}));});
assert.equal(reading.snapshot.day,day+1,'跨月跳转等待新数据时保留上一份完整列表');
assert.equal(reading.snapshot.items.length,2);
await act(async()=>{renderer.update(React.createElement(Harness,{selected:day+2,owner:'other-owner'}));});
assert.equal(reading.snapshot.day,day+1,'切换到相邻日期也不清空列表');
assert.equal(reading.refreshing,false,'切换日期不显示下拉刷新指示器');
await act(async()=>{renderer.update(React.createElement(Harness,{selected:day+2}));});
assert.equal(reading.snapshot,null,'切换 AI 时不能继续展示上一位的日程');
const interrupted=pending.at(-1);
await act(async()=>{renderer.update(React.createElement(Harness,{selected:day+2,active:false}));});
await act(async()=>{interrupted.resolve(result);});
assert.equal(reading.snapshot,null,'失焦后不提交未完成的读取结果');
await act(async()=>{renderer.unmount();});
console.log('日期交互验证通过：手势停稳提交、固定节点、快速切换与失焦请求隔离。');

// 已展开的日程范围在自动刷新时继续显示，游标与新结果来自同一次读取。
let pollCalendar;
const setIntervalBeforeCalendarPoll = globalThis.setInterval;
const clearIntervalBeforeCalendarPoll = globalThis.clearInterval;
const pollHandle = Symbol('calendar poll');
globalThis.setInterval = (callback, delay, ...args) => {
  if (delay !== 15_000) return setIntervalBeforeCalendarPoll(callback, delay, ...args);
  pollCalendar = callback;
  return pollHandle;
};
globalThis.clearInterval = handle => {
  if (handle !== pollHandle) clearIntervalBeforeCalendarPoll(handle);
};
try {
  await act(async()=>{renderer=create(React.createElement(Harness,{selected:day+1}));});
  const firstLoad = pending.at(-1);
  const firstPage = Array.from({length:25}, (_, index) => ({
    ...firstProjected, item:{...firstProjected.item, seriesId:`series-${index}`},
  }));
  const counts = [{key:firstLoad.input.day.key, count:27, runningCount:1}];
  const nextCursor = {rank:1, at:firstProjected.item.plannedAt, sourceId:'last-in-first-page'};
  await act(async()=>{firstLoad.resolve({counts,page:{items:firstPage,nextCursor}});});
  morePage = {items:[secondProjected],nextCursor:{...nextCursor, sourceId:'last-in-second-page'}};
  await act(async()=>{await reading.loadMore();});
  assert.equal(reading.snapshot.items.length,26);
  assert.equal(pagingInputs.at(-1).now,firstLoad.input.now,'连续分页沿用首屏的时间基准');

  await act(async()=>{pollCalendar();});
  assert.equal(reading.refreshing,false,'自动复核不弹出下拉刷新指示器');
  const refreshLoad = pending.at(-1);
  assert.equal(refreshLoad.input.limit,26);
  assert.equal(reading.snapshot.items.length,26,'刷新等待期间继续显示已加载的记录');
  const refreshedCursor = {...nextCursor,sourceId:'last-in-refreshed-window'};
  await act(async()=>{refreshLoad.resolve({counts,page:{items:[...firstPage,secondProjected],nextCursor:refreshedCursor}});});
  assert.equal(reading.snapshot.items.length,26);
  assert.deepEqual(reading.snapshot.cursor,refreshedCursor);
} finally {
  await act(async()=>{renderer.unmount();});
  globalThis.setInterval = setIntervalBeforeCalendarPoll;
  globalThis.clearInterval = clearIntervalBeforeCalendarPoll;
}

// 整页文字不进入玻璃的背景源；两个弹层复用同一纯星空场景。
let appStateListener;
const ScreenNative={
  ActivityIndicator:'ActivityIndicator',Pressable:'Pressable',RefreshControl:'RefreshControl',Text:'Text',View:'View',
  AppState:{currentState:'active',addEventListener:(event,listener)=>{appStateListener=listener;return{remove(){}};}},
  StyleSheet:{absoluteFill:{position:'absolute',inset:0}},
  FlatList:props=>React.createElement('FlatList',props,props.ListHeaderComponent,...props.data.map((item,index)=>React.createElement(React.Fragment,{key:props.keyExtractor(item,index)},props.renderItem({item,index}))),props.ListFooterComponent),
};
const {default:Screen}=loadUI('src/features/companion/presentation/ProactiveLifeScreen.tsx',{
  '@features/assistants':{getAIAssistantById:async()=>({name:'甲'}),getAssistantDisplayName:ai=>ai.name},
  './UpcomingSchedules':{default:'UpcomingSchedules'},
  'react-native':ScreenNative,'react-native-safe-area-context':{SafeAreaView:'SafeAreaView',useSafeAreaInsets:()=>({bottom:0})},
  'expo-router':{useFocusEffect:callback=>React.useEffect(callback,[callback])},
  'lucide-react-native':{CalendarDays:'CalendarDays',ChevronLeft:'ChevronLeft'},
  'react-native-reanimated':{useReducedMotion:()=>false},
  '@shared/theme':{GlassBackdrop:'GlassBackdrop',GlassSceneProvider:'GlassSceneProvider',getThemeById:()=>({colors:{text:{primary:'#fff'}}}),useTheme:()=>({effects:{glass:{enabled:true}}}),useThemedStyles:()=>({})},
  '@shared/ui':{Button:'Button',InputField:'InputField',ModalSheet:props=>props.visible?React.createElement('ModalSheet',props,props.children):null},
  '@shared/ui/space':{GalaxyBackground:'GalaxyBackground',ShootingStars:'ShootingStars'},
  './proactiveLifeCalendar':calendar,'./proactiveLifeViewModel':vm,'./ProactiveLifeScreen.styles':{},
  './ProactiveLifeCalendarArc':{default:'CalendarArc'},'./AIScheduleDetailContent':{default:'ScheduleDetail'},
  './useProactiveLifeCalendar':{default:(selected,active,ownerAIId)=>({snapshot:{ownerAIId:ownerAIId??'owner',enabled:true,items:[firstProjected],cursor:null},counts:[],loading:false,loadingMore:false,error:null,refresh(){},loadMore(){}})},
});
try{
  await act(async()=>{renderer=create(React.createElement(Screen,{onBack(){},ownerAIId:'owner-by-route'}));});
  await act(async()=>{renderer.root.findAllByType('View').find(node=>node.props.onLayout).props.onLayout({nativeEvent:{layout:{width:400,height:800}}});});
  const source=renderer.root.findByType('GlassBackdrop');
  assert.ok(renderer.root.findAllByType('Text').some(node=>node.props.children==='每天重复'),'首页重点日程也展示重复提示');
  source.findByType('GalaxyBackground');
  assert.equal(source.findAllByType('Text').length,0,'背景采样源不包含任何页面正文');
  const arcGroup=renderer.root.findAllByType('View').find(node=>node.children.some(child=>child.type==='CalendarArc'));
  const listViewport=renderer.root.findAllByType('View').find(node=>node.children.some(child=>child.type===ScreenNative.FlatList));
  await act(async()=>{arcGroup.props.onLayout({nativeEvent:{layout:{y:150,height:350}}});listViewport.props.onLayout({nativeEvent:{layout:{height:716}}});});
  assert.equal(renderer.root.findByType('CalendarArc').props.enabled,true);
  assert.equal(renderer.root.findByType('CalendarArc').props.inViewport,true,'采用刷新容器外的真实视口高度');
  // Android 刷新容器内的 ScrollView 可能仍报告旧的 Yoga 高度，不能影响真实可见范围。
  await act(async()=>{renderer.root.findByType('FlatList').props.onLayout?.({nativeEvent:{layout:{height:57}}});});
  assert.equal(renderer.root.findByType('CalendarArc').props.inViewport,true);
  await act(async()=>{renderer.root.findByType('FlatList').props.onScroll({nativeEvent:{contentOffset:{y:700}}});});
  assert.equal(renderer.root.findByType('CalendarArc').props.inViewport,false,'日期区域滚出屏幕后停止动画');
  assert.equal(renderer.root.findByType('CalendarArc').props.enabled,true,'屏幕外暂停不应关闭日期交互');
  await act(async()=>{renderer.root.findByType('FlatList').props.onScroll({nativeEvent:{contentOffset:{y:0}}});});
  assert.equal(renderer.root.findByType('CalendarArc').props.inViewport,true);
  const openJump=()=>renderer.root.findAllByType('Pressable').find(node=>node.findAllByType('Text').some(text=>text.props.children==='跳转日期')).props.onPress();
  await act(async()=>{openJump();});
  assert.equal(renderer.root.findByType('ModalSheet').props.title,'跳转日期');
  assert.equal(source.findAllByType('InputField').length,0);
  assert.equal(renderer.root.findByType('ShootingStars').props.active,false,'打开弹层停止流星');
  await act(async()=>{renderer.root.findByType('ModalSheet').props.onClose();});
  await act(async()=>{renderer.root.findAllByType('Pressable').find(node=>node.props.accessibilityLabel?.includes('查看日程详情')).props.onPress();});
  assert.equal(renderer.root.findByType('ModalSheet').props.title,'日程');
  assert.equal(renderer.root.findByType('ScheduleDetail').props.scheduleId,firstProjected.item.sourceId);
  assert.equal(renderer.root.findByType('ScheduleDetail').props.ownerAIId,'owner-by-route','活动详情保持所选 AI 身份');
  assert.equal(renderer.root.findByType('ScheduleDetail').props.occurrenceAt,firstProjected.item.plannedAt,'打开后续日期时携带所选期次时间');
  assert.equal(source.findAllByType('ScheduleDetail').length,0);
  await act(async()=>{renderer.root.findByType('ModalSheet').props.onClose();appStateListener('background');});
  assert.equal(renderer.root.findByType('ShootingStars').props.active,false,'应用进入后台后停止流星');
}finally{await act(async()=>{renderer.unmount();});}

// 后续日期的详情展示所选期次，编辑和停止仍操作真实系列，不制造新的日程身份。
const actualAt=new Date(Date.now()+86400000).toISOString();
const previewAt=new Date(Date.now()+3*86400000).toISOString();
const actualSchedule={scheduleId:'real-next',ownerAIId:'owner',remindAt:actualAt,createdAt:actualAt,
  claimedAt:null,summary:'每晚来找你',details:'每晚来找你',sourceExcerpt:'晚上见',triggerKind:'scheduled',status:'scheduled',recurrence:dailyRecurrence,systemCalendar:true};
let detailClosed=0,detailRefreshed=0;
const calendarRemovals=[];let calendarRemovalStatus='synced';
const cancelledSchedules=[];let capturedDialog=null,allowDialog=false;
let resultReason = null;
const {default:ScheduleDetail}=loadUI('src/features/companion/presentation/AIScheduleDetailContent.tsx',{
  'react-native':{ActivityIndicator:'ActivityIndicator',Pressable:'Pressable',ScrollView:'ScrollView',Text:'Text',View:'View'},
  'lucide-react-native':{CalendarClock:'CalendarClock',ChevronDown:'ChevronDown',ChevronUp:'ChevronUp'},
  '@shared/theme':{useTheme:()=>({effects:{glass:{enabled:true}},colors:{brand:{primary:'#fff'},text:{inverse:'#fff'}}}),useThemedStyles:()=>({})},
  '@shared/ui':{Button:'Button',showAppDialog(options){
    if(!allowDialog) throw new Error('只打开详情不应发起取消');
    capturedDialog=options;
  }},
  '../application':{
    getProactiveLifeScheduleDetail:async()=>({schedule:actualSchedule,resultReason}),
    cancelAIScheduleWithProjection:async input=>{cancelledSchedules.push(input);return {status:'cancelled'};},
    removeAIScheduleCalendarEvents:async input=>{
      calendarRemovals.push(input);actualSchedule.systemCalendar=false;
      return {status:'updated',calendar:calendarRemovalStatus};
    },
  },
  './proactiveLifeViewModel':vm,'./AIScheduleDetail.styles':{},'./AIScheduleEditor':{AIScheduleEditor:'ScheduleEditor'},
});
const detailTexts=()=>renderer.root.findAllByType('Text').map(node=>node.children.join(''));
const toggleRecords=()=>act(async()=>{renderer.root.findByType('Pressable').props.onPress();});
const pressButton=title=>act(async()=>{renderer.root.findAllByType('Button').find(node=>node.props.title===title).props.onPress();});
try{
  await act(async()=>{renderer=create(React.createElement(ScheduleDetail,{scheduleId:'real-next',ownerAIId:'owner',occurrenceAt:previewAt,onClose:()=>detailClosed++,onChanged:()=>detailRefreshed++}));});
  assert.ok(detailTexts().includes(`计划 · ${vm.formatProactiveLifeDate(previewAt)}`));
  assert.ok(detailTexts().includes(vm.formatProactiveLifeClock(previewAt)));
  assert.ok(detailTexts().includes('每天重复'));
  assert.ok(!detailTexts().includes('晚上见'),'来源对话默认收起');
  assert.ok(!detailTexts().some(text=>text.startsWith('创建于')));
  await toggleRecords();
  assert.ok(detailTexts().includes('晚上见'));
  assert.ok(detailTexts().includes(`创建于 ${vm.formatProactiveLifeFullDateTime(actualAt)}`));
  await pressButton('移除系列日历提醒');
  assert.deepEqual(calendarRemovals,[{ownerAIId:'owner',scope:'series',scheduleId:'real-next'}]);
  allowDialog=true;
  await pressButton('停止后续重复');
  assert.equal(capturedDialog.title,'停止这条日程的后续重复？');
  assert.deepEqual(capturedDialog.buttons.map(button=>({text:button.text,style:button.style})),[
    {text:'终止日程',style:'destructive'},
    {text:'再想想',style:'cancel'},
  ]);
  await act(async()=>{await capturedDialog.buttons[0].onPress();});
  assert.deepEqual(cancelledSchedules,[{scheduleId:'real-next',ownerAIId:'owner'}]);
  assert.equal(detailRefreshed,2);assert.equal(detailClosed,1);
  detailRefreshed=1;detailClosed=0;allowDialog=false;
  await pressButton('编辑日程');
  const editor = renderer.root.findByType('ScheduleEditor');
  assert.equal(editor.props.schedule.scheduleId,'real-next');
  assert.equal(editor.props.schedule.status,'scheduled','移除日历不取消应用内日程');
  assert.equal(editor.props.projected,true);
  assert.ok(!detailTexts().includes('每晚来找你'),'编辑时收起详情');
  await act(async()=>{editor.props.onCancel();});
  assert.ok(detailTexts().includes('每晚来找你'),'取消编辑返回详情');
  await pressButton('编辑日程');
  await act(async()=>{renderer.root.findByType('ScheduleEditor').props.onSaved(actualSchedule, false);});
  assert.equal(detailRefreshed,2);assert.equal(detailClosed,1,'编辑规则后关闭已失效的后续日期预览');
  actualSchedule.claimedAt=actualAt;actualSchedule.status='consumed';actualSchedule.systemCalendar=true;
  resultReason = 'MODEL_REQUEST_FAILED:network';
  await act(async()=>{renderer.update(React.createElement(ScheduleDetail,{key:'rolled',scheduleId:'real-next',ownerAIId:'owner',occurrenceAt:previewAt,onClose(){},onChanged(){}}));});
  await toggleRecords();
  assert.ok(!detailTexts().some(text=>text.startsWith('实际开始于')),
    '重复日程预览不显示其他期次的实际开始时间');
  assert.equal(detailTexts().some(text=>text.includes('网络错误')), false);
  await act(async()=>{renderer.update(React.createElement(ScheduleDetail,{key:'history',scheduleId:'real-next',ownerAIId:'owner',onClose(){},onChanged(){}}));});
  const historyText = detailTexts();
  assert.ok(historyText.includes('执行情况'));
  assert.ok(historyText.includes('连接 AI 服务时发生网络错误，没能收到完整回复。'));
  assert.equal(historyText.some(text=>text.includes('MODEL_REQUEST_FAILED')), false);
  assert.ok(!historyText.some(text=>text.startsWith('实际开始于')));
  await toggleRecords();
  assert.ok(detailTexts().includes(`实际开始于 ${vm.formatProactiveLifeFullDateTime(actualAt)}`));
  assert.match(vm.describeProactiveLifeScheduleResult(actualSchedule, 'MODEL_REQUEST_FAILED', Date.now()), /当时没有记录具体原因/);
  calendarRemovalStatus='permission_required';
  await pressButton('移除系列日历提醒');
  assert.equal(calendarRemovals.length,2,'历史日程也能独立移除系统事件');
  assert.equal(actualSchedule.status,'consumed');
  assert.ok(renderer.root.findAllByType('Text').some(node=>node.children.join('').includes('旧系统事件尚未全部移除')),'缺权限明确显示尚未移除，不误报系统清理完成');
}finally{await act(async()=>{renderer.unmount();});}

// 共享流星最多一个；暂停既清除下一次生成，也取消当前飞行。
const timers=new Map();let nextTimer=0,flightCancelled=0;
const originalSetInterval=globalThis.setInterval,originalClearInterval=globalThis.clearInterval,originalRandom=Math.random;
const {default:ShootingStars}=loadUI('src/shared/ui/space/ShootingStars.tsx',{
  'react-native':{StyleSheet:{create:styles=>styles}},
  '@shared/theme':{getThemeById:()=>({colors:{text:{primary:'#fff'}}})},
  'react-native-reanimated':{...animations,cancelAnimation:()=>{flightCancelled++;},withTiming:value=>value},
});
try{
  globalThis.setInterval=callback=>{const id=++nextTimer;timers.set(id,callback);return id;};
  globalThis.clearInterval=id=>timers.delete(id);
  Math.random=()=>0.9;
  await act(async()=>{renderer=create(React.createElement(ShootingStars,{width:400,height:800,active:true}));});
  assert.equal(timers.size,1);
  await act(async()=>{[...timers.values()][0]();});
  assert.equal(renderer.root.findAllByType('AnimatedView').length,1);
  await act(async()=>{[...timers.values()][0]();});
  assert.equal(renderer.root.findAllByType('AnimatedView').length,1,'不能叠加多条流星');
  await act(async()=>{renderer.update(React.createElement(ShootingStars,{width:400,height:800,active:false}));});
  assert.equal(timers.size,0);
  assert.equal(renderer.root.findAllByType('AnimatedView').length,0);
  assert.ok(flightCancelled>0);
}finally{
  await act(async()=>{renderer.unmount();});
  globalThis.setInterval=originalSetInterval;globalThis.clearInterval=originalClearInterval;Math.random=originalRandom;
}
// 通过表单保存真实修改参数。只改内容须保留重复期次，日期无效时不得提交。
const timing = loadTypeScriptModule('src/features/companion/domain/AIScheduleTiming.ts');
const updates = [];
const formTheme = {useTheme:()=>({effects:{glass:{enabled:true}}}),useThemedStyles:()=>({})};
const { AIScheduleEditor } = loadUI('src/features/companion/presentation/AIScheduleEditor.tsx',{
  'react-native':{...ScreenNative,ScrollView:'ScrollView'}, '@shared/theme':formTheme, '@shared/ui':{Button:'Button',InputField:'InputField'},
  '../domain/AISchedule':loadTypeScriptModule('src/features/companion/domain/AISchedule.ts',{'./AIScheduleTiming':timing}),
  '../domain/AIScheduleTiming':timing,'./proactiveLifeCalendar':calendar,'./proactiveLifeViewModel':vm,'./AIScheduleDetail.styles':{},
  './AIScheduleEditor.styles':{},
  '../application/AIScheduleProjectionOwner':{updateAIScheduleWithProjection:async input=>{
    updates.push(input);
    return {status:'updated',schedule:input,projection:{status:'scheduled'},calendar:'internal_only'};
  }},
});
const editSchedule={ ownerAIId:'owner',scheduleId:'real',updatedAt:'2030-01-01T00:00:00Z',summary:'交材料',
  details:'交材料',remindAt:'2099-04-20T13:00:00.000Z',recurrence:dailyRecurrence };
const changeField=(label,value)=>act(async()=>{renderer.root.findAllByType('InputField').find(node=>node.props.label===label).props.onChangeText(value);});
const openEditor=(key,schedule)=>act(async()=>{
  const form = React.createElement(AIScheduleEditor,{key,schedule,projected:false,onCancel(){},onSaved(){}});
  if (renderer) renderer.update(form);
  else renderer=create(form);
});
try {
  renderer=undefined;
  await openEditor('content',editSchedule);
  await changeField('日程标题','带证件');
  await pressButton('保存日程');
  assert.deepEqual(updates[0],{scheduleId:'real',ownerAIId:'owner',expectedUpdatedAt:editSchedule.updatedAt,summary:'带证件',details:'带证件'});
  await openEditor('timing',editSchedule);
  await changeField('起始日期','2099-02-30');
  await pressButton('保存日程');
  assert.equal(updates.length,1);
  await changeField('起始日期','2099-04-22');
  await changeField('时间（24 小时制）','09:45');
  await changeField('详细内容','带证件和复印件');
  await pressButton('保存日程');
  assert.equal(updates[1].remindAt,'2099-04-22T01:45:00.000Z');
  assert.equal(updates[1].details,'带证件和复印件');
  assert.deepEqual(updates[1].recurrence,{...dailyRecurrence,hour:9,minute:45});
  await openEditor('once',{...editSchedule,recurrence:null});
  await changeField('日期','2099-04-23');
  await changeField('时间（24 小时制）','18:30');
  await pressButton('保存日程');
  assert.equal(updates[2].remindAt,new Date(2099,3,23,18,30).toISOString());
  assert.equal(updates[2].recurrence,null);
} finally { await act(async()=>{renderer.unmount();}); }

const jumpDates=[];
const future = { scheduleId:'later', summary:'带证件', remindAt:'2099-10-22T07:00:00.000Z' };
const {default:Upcoming}=loadUI('src/features/companion/presentation/UpcomingSchedules.tsx',{
  'react-native':{...ScreenNative,FlatList:props=>React.createElement('View',null,props.ListHeaderComponent,
    ...(props.data??[]).map(item=>React.createElement(React.Fragment,{key:props.keyExtractor(item)},props.renderItem({item}))),props.ListFooterComponent)},
  '@shared/theme':formTheme,'@shared/ui':{Button:'Button'},'./AIScheduleDetail.styles':{},
  './proactiveLifeCalendar':calendar,'./proactiveLifeViewModel':vm,
  '../application':{listFutureAISchedules:async(id,after)=>{
    assert.equal(id,'owner');
    return after ? {items:[future],nextCursor:null}
      : {items:[{...future,scheduleId:'first',summary:'先办这件事'}],nextCursor:{scheduleId:'first',remindAt:future.remindAt}};
  }},
});
try {
  await act(async()=>{renderer=create(React.createElement(Upcoming,{aiId:'owner',onChoose:date=>jumpDates.push(date)}));});
  await pressButton('加载更多日程');
  assert.equal(renderer.root.findAllByType('Pressable').length,2);
  await act(async()=>{renderer.root.findAllByType('Pressable')[1].props.onPress();});
  assert.deepEqual(jumpDates,[calendar.calendarDay(new Date(future.remindAt))]);
} finally { await act(async()=>{renderer.unmount();}); }

console.log('宇宙页面验证通过：可见区域旋转、流星生命周期与两个弹层的正文采样隔离。');
