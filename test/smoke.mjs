import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { pathToFileURL } from 'node:url';
import * as compat from '../index.js';

// Load only the pinned, isolated test installation; no user profiles.
const root = new URL('node_modules/', pathToFileURL(`${process.argv[2]}/`));
const pkg = (name, file = 'lib/index.js') => new URL(`@deepseek-ai/${name}/${file}`, root);
const version = JSON.parse(readFileSync(pkg('dsh-agent-loop', 'package.json'))).version;
assert.ok(['0.3.0-rc.3', '0.3.0-rc.4'].includes(version));
registerHooks({ load(url, context, next) {
  if (!url.startsWith(root.href) || !url.endsWith('.ts')) return next(url, context);
  return { format: 'module', source: stripTypeScriptTypes(readFileSync(new URL(url), 'utf8')), shortCircuit: true };
} });
// Serve only synthetic streams. Reject every unexpected destination or extra request.
const queue = [];
let requests = 0;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init);
  const expected = queue.shift();
  assert.ok(expected, 'unexpected request');
  assert.equal(req.url, expected.url);
  assert.equal(req.method, 'POST');
  try { expected.check(await req.json()); } catch (e) { console.error(e); throw e; }
  requests++;
  return new Response(expected.body, { headers: { 'content-type': 'text/event-stream' } });
};
const { Context } = await import(pkg('cordis'));
const { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } = await import(pkg('dsh-agent-loop-testkit'));
const { defineContentToolFixture } = await import(pkg('dsh-tool-testkit'));
const { createUserMessage } = await import(pkg('dsh-llm'));
const { PiAiAdapter } = await import(pkg('dsh-llm-pi-ai'));
const { resolveProfiles } = await import(pkg('dsh-llm-pi-ai', 'src/config.ts'));
const { DeepSeekAdapter } = await import(pkg('dsh-llm-deepseek'));
const { resolveAdapterOptions } = await import(pkg('dsh-llm-deepseek', 'src/config.ts'));
const gpt = { provider: 'gpt-fixture', model: 'gpt-smoke', reasoningEffort: 'high' };
const deepseek = { provider: 'deepseek-account', model: 'deepseek-fixture' };
const base = 'https://fixture.invalid/v1';
const marker = 'For the selected GPT route';
const text = (value) => ({ type: 'text', text: value });
const sse = (type, value) => `event: ${type}\ndata: ${JSON.stringify({type, ...value})}\n\n`;
function gptResponse(id, answer, label, name = 'echo_fixture') {
  const items = [];
  if (typeof answer === 'string') items.push({ type:'message', id:`msg_${id}`, role:'assistant', phase:label === undefined ? 'final_answer' : 'commentary', status:'completed', content:[{type:'output_text', text:answer, annotations:[]}] });
  if (label !== undefined) items.push({ type:'function_call', id:`fc_${id}`, call_id:`call_${id}`, name, arguments:JSON.stringify(name==='echo_fixture'?{label}:label), status:'completed' });
  return items.map((item, i) => {
    const fields = {output_index:i};
    const message = item.type === 'message';
    const type = message ? 'response.output_text.delta' : 'response.function_call_arguments.delta';
    const data = message ? answer : item.arguments;
    const split = Math.ceil(data.length / 2);
    return sse('response.output_item.added',{...fields,item:message ? {...item,content:[]} : {...item,arguments:''}})
      + (message ? sse('response.content_part.added',{...fields,content_index:0,part:{type:'output_text',text:'',annotations:[]}}) : '')
      + sse(type,{...fields,delta:data.slice(0,split)}) + sse(type,{...fields,delta:data.slice(split)})
      + sse('response.output_item.done',{...fields,item});
  }).join('') + sse('response.completed',{response:{id:`resp_${id}`,model:gpt.model,status:'completed',output:items}});
}
function gptRequest(id, answer, label, receipts = [], name, options = {}) {
  const { withPlugin = true, withWireFix = true, observe = () => {} } = options;
  queue.push({ url: `${base}/responses`, body: gptResponse(id,answer,label,name), check(body) {
    assert.equal(body.model,gpt.model);
    assert.equal(body.reasoning.effort,'high');
    assert.equal(body.max_output_tokens,256);
    assert.equal(body.temperature,undefined);
    assert.equal(body.text?.verbosity,undefined);
    const instructions = body.input.filter(item => ['developer','system'].includes(item.role));
    assert.equal(JSON.stringify(instructions).includes(marker),withPlugin);
    assert.equal(JSON.stringify(instructions).includes('ordinary user-visible assistant text'),withPlugin);
    const tool = body.tools.find(x=>x.name==='echo_fixture');
    assert.deepEqual(tool.parameters.required,['label']);
    const bash = body.tools.find(tool=>tool.name==='bash');
    assert.deepEqual(bash.parameters.required,['description','command']);
    assert.ok(bash.parameters.properties.workdir);
    assert.ok(body.tools.some(tool=>tool.name==='terminal_open'));
    for (const definition of body.tools.filter(tool=>tool.type==='function')) {
      if (withWireFix) assert.equal(definition.strict,false);
      else assert.equal(Object.hasOwn(definition,'strict'),false);
    }
    const results = body.input.filter(x=>x.type==='function_call_output');
    assert.deepEqual(results.map(x=>x.call_id),receipts.map(([call])=>`call_${call}`));
    for (const [i, [, value]] of receipts.entries()) assert.ok(JSON.stringify(results[i].output).includes(value));
    observe(body);
  }});
}
function deepseekRequest(observe,{id='ds', name, args, answer='deepseek-ok'}={}) {
  const block = name ? {type:'tool_use',id:`call_${id}`,name,input:{}} : {type:'text',text:''};
  const delta = name ? {type:'input_json_delta',partial_json:JSON.stringify(args)} : {type:'text_delta',text:answer};
  const body = sse('message_start',{message:{id:'msg_ds',model:deepseek.model,type:'message',role:'assistant',content:[],usage:{input_tokens:1,output_tokens:0}}})
    + sse('content_block_start',{index:0,content_block:block})
    + sse('content_block_delta',{index:0,delta})
    + sse('content_block_stop',{index:0}) + sse('message_delta',{delta:{stop_reason:name?'tool_use':'end_turn'},usage:{output_tokens:1}})
    + sse('message_stop',{});
  queue.push({url:`${base}/messages`,body,check(request) {
    assert.equal(request.model,deepseek.model);
    assert.ok(request.tools.some(tool=>tool.name==='bash'));
    assert.ok(request.tools.some(tool=>tool.name==='terminal_open'));
    assert.doesNotMatch(JSON.stringify(request),new RegExp(marker));
    assert.doesNotMatch(JSON.stringify(request),/Keep simple answers concise/);
    observe(request);
  }});
}
async function partition(withPlugin, withWireFix) {
  const ctx = new Context();
  try {
    await mountAgentLoopTestDependencies(ctx,{workingDirectory:true});
    for (const name of ['dsh-subprocess-local','dsh-bash-local','dsh-shell-env','dsh-tool-bash','dsh-sandbox-policy','dsh-terminal','dsh-terminal-bash','dsh-tool-terminal']) {
      const module = await import(pkg(name));
      await ctx.plugin(module.default ?? module, name==='dsh-sandbox-policy'?{mode:'danger-full-access'}:{});
    }
    if (withPlugin) {
      // The offline harness does not mount DSH's human-command bundle; expose
      // its narrow registration seam so the plugin can register its command.
      ctx.provide('commands', { register: () => () => {} });
      await ctx.plugin(compat, {routes:[gpt]});
    }
    const profiles = resolveProfiles({[gpt.provider]:{
      api:'openai-responses',baseURL:base,transport:'sse',
      models:[{id:gpt.model,contextWindow:16000,maxTokens:256,reasoningEfforts:{high:'high'},
        ...(withWireFix ? {compat:{supportsStrictMode:true}} : {}),
      }],
    }});
    ctx.llm.registerAdapter([gpt.provider],new PiAiAdapter({profiles:()=>profiles,resolveApiKey:async()=> 'synthetic',auth:{}}));
    const options = resolveAdapterOptions({baseURL:base,thinking:'disabled',maxTokens:128});
    ctx.llm.registerAdapter([deepseek.provider],new DeepSeekAdapter({options:()=>options,resolveAuth:async()=>({headers:{'x-api-key':'synthetic'}}),resolveUserId:()=> 'offline-fixture',prepareExtensions:async()=>({fields:{},accept:async()=>{}})}));
    const executed = [];
    ctx.tools.register(defineContentToolFixture({name:'echo_fixture',description:'Echo fixture input.',parameters:{label:{type:'string',required:true},note:{type:'string'}},execute:async ({label,note})=>{
      assert.equal(note,undefined);
      executed.push(label);
      return [text(`receipt:${label}`)];
    }}));
    const harness = await mountAgentLoopTestHarness(ctx);
    async function run(id, route, answer, exchange = [answer], question = 'synthetic smoke input') {
      const agent = await harness.create(id,route);
      const done = Promise.withResolvers();
      const durable = [];
      const deltas = [];
      const dispose = ctx.on('session/event',(session,event)=>{
        if (session !== agent.session) return;
        if (event.type==='turn/end') done.resolve(event.data);
        if (event.type==='tool/result') durable.push(event.data.message.isError ? 'tool-error' : 'tool-result');
        if (event.type==='assistant/message') {
          durable.push(...event.data.message.content.filter(b=>b.type==='text').map(b=>b.text));
        }
      });
      const disposeStream = ctx.on('agent/assistant-stream', ({agent: subject, frame})=>{
        if (subject===agent && frame.type==='chunk' && frame.chunk.type==='text-delta') deltas.push(frame.chunk.text);
      });
      try {
        agent.send(createUserMessage({content:[text(question)],source:{kind:'human'}}),'next-turn',true);
        const timer=setTimeout(()=>done.reject(new Error(`timeout: ${id}`)),3000);
        try {
          const result=await done.promise;
          assert.equal(result.reason.kind,'completed',JSON.stringify(result));
        } finally { clearTimeout(timer); }
        await agent.whenIdle();
        assert.ok(agent.session.deriveMessages().some(m=>m.role==='assistant' && m.content.some(b=>b.type==='text' && b.text===answer)));
        assert.equal(queue.length,0);
        if (exchange) {
          assert.deepEqual(durable,exchange);
          assert.equal(deltas.join(''),exchange.filter(item=>item!=='tool-result' && item!=='tool-error').join(''));
        }
      } finally { disposeStream(); dispose(); }
    }
    const cliArgs={description:'Print fixture value without writing files',command:`printf '%s\\n' native-bash-ok`};
    let gptTools;
    gptRequest('wire','wire-ok',undefined,[],undefined,{withPlugin,withWireFix,observe:body=>{gptTools=body.tools;}});
    await run('gpt-wire',gpt,'wire-ok');
    // Run DeepSeek before any GPT PTY so its generated terminal ID is comparable.
    const deepseekRequests = [];
    deepseekRequest(value=>{deepseekRequests.push(value);}); await run('deepseek',deepseek,'deepseek-ok');
    const dsResults=(body, expected)=>{
      deepseekRequests.push(body);
      const blocks=body.messages.flatMap(m=>m.content).filter(b=>b?.type==='tool_result');
      assert.deepEqual(blocks.map(b=>b.tool_use_id),expected.map(([call])=>`call_${call}`));
      for(const [i,[,value]] of expected.entries()) { assert.equal(blocks[i].is_error,false); assert.ok(JSON.stringify(blocks[i].content).includes(value),JSON.stringify(blocks[i])); }
    };
    deepseekRequest(body=>dsResults(body,[]),{id:'ds_bash',name:'bash',args:cliArgs});
    deepseekRequest(body=>dsResults(body,[['ds_bash','native-bash-ok']]),{id:'ds_pty',name:'terminal_open',args:{type:'shell'}});
    deepseekRequest(body=>dsResults(body,[['ds_bash','native-bash-ok'],['ds_pty','pty-']]),{answer:'native-tools-ok'});
    await run('deepseek-native-tools',deepseek,'native-tools-ok',null);

    if (withWireFix && !withPlugin) {
      // Isolate the wire change from the prompt and keep invalid args an error.
      const noPrompt = {withPlugin,withWireFix};
      gptRequest('gpt_bad',null,{...cliArgs,timeoutMs:0},[],'bash',noPrompt);
      gptRequest('gpt_bash',null,cliArgs,[['gpt_bad','timeoutMs']],'bash',noPrompt);
      gptRequest('gpt_pty',null,{type:'shell'},[['gpt_bad','timeoutMs'],['gpt_bash','native-bash-ok']],'terminal_open',noPrompt);
      gptRequest('gpt_finish','native-tools-ok',undefined,[['gpt_bad','timeoutMs'],['gpt_bash','native-bash-ok'],['gpt_pty','pty-']],undefined,noPrompt);
      await run('gpt-native-tools',gpt,'native-tools-ok',['tool-error','tool-result','tool-result','native-tools-ok']);
    }
    if (withPlugin) {
      gptRequest('plain','4'); await run('plain',gpt,'4',['4'],'What is 2 + 2?');
      gptRequest('one',null,'first'); gptRequest('one_end','one-ok',undefined,[['one','receipt:first']]);
      await run('one',gpt,'one-ok',null);
      const opener = 'I will check the initial value before deciding what to verify next.';
      const update = 'The first receipt changes the next check; I will verify the derived value.';
      const commentary = (body) => body.input.filter(item=>item.type==='message' && item.role==='assistant').map(item=>{
        assert.equal(item.phase,'commentary');
        return item.content.map(part=>part.text).join('');
      });
      gptRequest('two_a',opener,'second');
      gptRequest('two_b',update,'receipt:second',[['two_a','receipt:second']],undefined,{observe:body=>assert.deepEqual(commentary(body),[opener])});
      const summary = 'Both checks returned the expected values: receipt:second, then receipt:receipt:second.';
      gptRequest('two_end',summary,undefined,[['two_a','receipt:second'],['two_b','receipt:receipt:second']],undefined,{observe:body=>assert.deepEqual(commentary(body),[opener,update])});
      await run('two',gpt,summary,[opener,'tool-result',update,'tool-result',summary],'Check the second fixture value and verify a result derived from its first receipt.');
      assert.deepEqual(executed,['first','second','receipt:second']);
    }
    return {deepseekRequests,gptTools};
  } finally { await ctx.fiber.dispose(); }
}
const baseline = await partition(false,false);
const wire = await partition(false,true);
const expression = await partition(true,true);
assert.deepEqual(wire.gptTools.map(({strict,...tool})=>tool),baseline.gptTools,'non-strict opt-out rewrote tool schemas');
assert.deepEqual(expression.gptTools,wire.gptTools,'prompt plugin changed GPT tool schemas');
assert.deepEqual(wire.deepseekRequests,baseline.deepseekRequests,'wire fix changed DeepSeek requests');
assert.deepEqual(expression.deepseekRequests,baseline.deepseekRequests,'prompt plugin changed DeepSeek requests');
assert.equal(requests,25);
console.log(`${version}: PASS explicit non-strict Responses, native validation/Bash/PTY and receipts; DeepSeek request equality; short answer, live & durable commentary order, commentary replay and final answer; ${requests} offline requests`);
