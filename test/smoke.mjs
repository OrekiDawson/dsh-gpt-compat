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
  expected.check(await req.json());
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
function gptResponse(id, answer, label) {
  const item = label === undefined
    ? { type:'message', id:`msg_${id}`, role:'assistant', status:'completed', content:[{type:'output_text', text:answer, annotations:[]}] }
    : { type:'function_call', id:`fc_${id}`, call_id:`call_${id}`, name:'echo_fixture', arguments:JSON.stringify({label}), status:'completed' };
  return sse('response.output_item.added', {output_index:0,item: label === undefined ? {...item,content:[]} : {...item,arguments:''}})
    + (label === undefined ? sse('response.output_text.delta',{output_index:0,delta:answer}) : sse('response.function_call_arguments.delta',{output_index:0,delta:item.arguments}))
    + sse('response.output_item.done', {output_index:0,item})
    + sse('response.completed', {response:{id:`resp_${id}`,model:gpt.model,status:'completed',output:[item]}});
}
function gptRequest(id, answer, label, receipts = []) {
  queue.push({ url: `${base}/responses`, body: gptResponse(id,answer,label), check(body) {
    assert.equal(body.model,gpt.model);
    assert.equal(body.reasoning.effort,'high');
    assert.match(JSON.stringify(body.input ?? []),new RegExp(marker));
    const tool = body.tools.find(x=>x.name==='echo_fixture');
    assert.deepEqual(tool.parameters.required,['label']);
    const results = body.input.filter(x=>x.type==='function_call_output');
    assert.deepEqual(results.map(x=>x.call_id),receipts.map(([call])=>`call_${call}`));
    for (const [i, [, value]] of receipts.entries()) assert.ok(JSON.stringify(results[i].output).includes(value));
  }});
}
function deepseekRequest(observe) {
  const body = sse('message_start',{message:{id:'msg_ds',model:deepseek.model,type:'message',role:'assistant',content:[],usage:{input_tokens:1,output_tokens:0}}})
    + sse('content_block_start',{index:0,content_block:{type:'text',text:''}})
    + sse('content_block_delta',{index:0,delta:{type:'text_delta',text:'deepseek-ok'}})
    + sse('content_block_stop',{index:0}) + sse('message_delta',{delta:{stop_reason:'end_turn'},usage:{output_tokens:1}})
    + sse('message_stop',{});
  queue.push({url:`${base}/messages`,body,check(request) {
    assert.equal(request.model,deepseek.model);
    assert.doesNotMatch(JSON.stringify(request),new RegExp(marker));
    observe(request);
  }});
}
async function partition(withPlugin) {
  const ctx = new Context();
  try {
    await mountAgentLoopTestDependencies(ctx);
    if (withPlugin) await ctx.plugin(compat, {routes:[gpt]});
    const profiles = resolveProfiles({[gpt.provider]:{api:'openai-responses',baseURL:base,transport:'sse',models:[{id:gpt.model,contextWindow:16000,maxTokens:256,reasoningEfforts:{high:'high'}}]}});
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
    async function run(id, route, answer) {
      const agent = await harness.create(id,route);
      const done = Promise.withResolvers();
      const dispose = ctx.on('session/event',(session,event)=>{
        if(session===agent.session && event.type==='turn/end') done.resolve(event.data);
      });
      try {
        agent.send(createUserMessage({content:[text('synthetic smoke input')],source:{kind:'human'}}),'next-turn',true);
        const timer=setTimeout(()=>done.reject(new Error(`timeout: ${id}`)),3000);
        try {
          const result=await done.promise;
          assert.equal(result.reason.kind,'completed',JSON.stringify(result));
        } finally { clearTimeout(timer); }
        await agent.whenIdle();
        assert.ok(agent.session.deriveMessages().some(m=>m.role==='assistant' && m.content.some(b=>b.type==='text' && b.text===answer)));
        assert.equal(queue.length,0);
      } finally { dispose(); }
    }
    if (withPlugin) {
      gptRequest('plain','plain-ok'); await run('plain',gpt,'plain-ok');
      gptRequest('one',null,'first'); gptRequest('one_end','one-ok',undefined,[['one','receipt:first']]);
      await run('one',gpt,'one-ok');
      gptRequest('two_a',null,'second'); gptRequest('two_b',null,'receipt:second',[['two_a','receipt:second']]);
      gptRequest('two_end','two-ok',undefined,[['two_a','receipt:second'],['two_b','receipt:receipt:second']]);
      await run('two',gpt,'two-ok');
      assert.deepEqual(executed,['first','second','receipt:second']);
    }
    let request;
    deepseekRequest(value=>{request=value;}); await run('deepseek',deepseek,'deepseek-ok');
    return request;
  } finally { await ctx.fiber.dispose(); }
}
const baseline = await partition(false);
assert.deepEqual(await partition(true),baseline,'DeepSeek request changed');
assert.equal(requests,8);
console.log(`${version}: PASS text, one tool round, two tool rounds, DeepSeek request equality; ${requests} offline requests`);
