'use strict';
const $ = id => document.getElementById(id);
let nextShareCursor; let nextCursor; let emailReady = false; let pool; let memories = []; let imported; let pending = false;
const status = text => { $('status').textContent = text; };
async function api(path, data) {
  const response = await fetch('/api/team' + path, { method: data === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...(data === undefined ? {} : { body: JSON.stringify(data) }) });
  const value = await response.json(); if (!response.ok) { const error = new Error(value.error || 'Request failed'); error.status = response.status; throw error; } return value;
}
async function run(action) { if (pending) return; pending = true; $('pools').disabled = true; document.querySelectorAll('button').forEach(button => { button.disabled = true; }); status('Saving or loading…'); try { const message=await action(); status(typeof message==='string'?message:'Ready'); } catch (error) { status('Failed: ' + error.message); } finally { pending = false; $('pools').disabled = false; document.querySelectorAll('button').forEach(button => { button.disabled = false; }); updateSelection(); } }
const route = suffix => '/pools/' + encodeURIComponent(pool.id) + suffix;
const selected = () => [...document.querySelectorAll('#memories input:checked')].map(input => input.value);
const context = () => ({ repository: $('project').value || undefined, conversation: $('conversation').value || undefined });
function line(parent, tag, text) { const el = document.createElement(tag); el.textContent = text; parent.append(el); return el; }
function updateSelection() { const n = selected().length; $('selection-count').textContent = n + ' selected'; $('download').disabled = pending || !n; $('open-share').disabled = pending || !n; }
function renderMemories(rows) { $('memory-count').textContent = memories.length + ' saved ' + (memories.length === 1 ? 'memory' : 'memories'); $('memories').replaceChildren(); if (!rows.length) line($('memories'), 'p', memories.length ? 'No matching memories. Try another search or Show all.' : 'No memories yet. Add your first memory to this pool.'); for (const row of rows) { const memory = row.memory || row; const article = document.createElement('article'); article.className = 'card'; const label = document.createElement('label'); label.className = 'check-label'; const check = document.createElement('input'); check.type = 'checkbox'; check.value = memory.id; label.append(check, document.createTextNode('Include in handoff')); article.append(label); const parts = memory.text.split('\n'); if (parts.length > 1 && parts[0].length < 120) { line(article, 'h3', parts.shift()); line(article, 'p', parts.join('\n').trim()); } else line(article, 'p', memory.text); line(article, 'small', [memory.kind || 'raw', memory.project, memory.session, memory.locator, row.contributorId ? 'Contributor: ' + row.contributorId : ''].filter(Boolean).join(' · ')); $('memories').append(article); } updateSelection(); }
function deliveryText(items) { return items.map(item=>item.email+': '+(item.status==='sent'?'Accepted by email provider':item.status==='unknown'?'Delivery uncertain; not resent':item.status)).join(' · '); }
function addSendButton(parent,shareId,deliveries=[]) {
 const button=line(parent,'button','Send invitations'); button.type='button';
 const receipt=line(parent,'span',deliveryText(deliveries));
 button.onclick=()=>run(async()=>{
 const result=await api(route('/shares/'+encodeURIComponent(shareId)+'/send'),{});
 receipt.textContent=deliveryText(result.deliveries);
 });
}
async function policies() { const query = new URLSearchParams(Object.entries(context()).filter(([, v]) => v)); const result = await api(route('/policy') + '?' + query); const effective = Object.keys(result.policies).length ? result.effective : { destination: pool.visibility, pool: pool.id, autoSave: false }; const target = effective.destination === 'off' ? 'Saving is turned off.' : effective.destination === 'private' ? 'New memories stay private.' : effective.pool === pool.id ? 'New memories go to ' + pool.name + ' (shared).' : 'New memories are configured for a different shared pool. Choose that pool before saving.'; $('effective-policy').textContent = target + ' Automatic capture ' + (effective.autoSave ? 'on for supported tools.' : 'off.') + ((context().repository || context().conversation) ? ' Project and conversation settings are included.' : ''); }
async function refresh() { if (!pool) return; const page=await api(route('/memories')); memories=page.memories; nextCursor=page.nextCursor; $('load-more').hidden=!nextCursor; renderMemories(memories); await policies(); const members = (await api(route('/members'))).members; $('members').replaceChildren(); members.forEach(member => line($('members'), 'p', member.name + ' · ' + member.role + ' · ' + member.userId)); await loadShares(false); }
async function choose(preferred, strict = false) { const list = (await api('/pools')).pools; const old = preferred || $('pools').value; const missing = strict && !!preferred && !list.some(p => p.id === preferred); $('pools').replaceChildren(); if (missing && list.length) { const placeholder = line($('pools'), 'option', 'Choose a pool'); placeholder.value = ''; placeholder.disabled = true; } list.forEach(p => { const option = line($('pools'), 'option', p.name + ' · ' + p.visibility); option.value = p.id; }); if (missing) $('pools').value = ''; else if (list.some(p => p.id === old)) $('pools').value = old; pool = list.find(p => p.id === $('pools').value); $('pool-tools').hidden = !pool; $('destination').textContent = pool ? 'Saving to ' + pool.name + ' (' + pool.visibility + '). Your role: ' + pool.role : missing ? 'The requested pool is unavailable. Choose a pool you can access or ask its owner for access.' : 'Create a pool to begin.'; $('new-pool').open = !list.length; if (pool) { $('capture-panel').hidden = true; $('share-panel').hidden = true; $('add-memory').hidden = pool.role === 'reader'; $('open-share').hidden = pool.role === 'reader'; $('capture').hidden = pool.role === 'reader'; $('share').hidden = pool.role === 'reader'; $('index').hidden = pool.role === 'reader'; $('policy-form').hidden = pool.role === 'reader'; $('grant').hidden = pool.role !== 'owner'; $('connect-repository').hidden = pool.role === 'reader'; $('repositories').replaceChildren(); await refresh(); } return missing ? 'The requested pool is unavailable for this account.' : undefined; }
async function signedIn() { const { user, capabilities } = await api('/me'); emailReady=!!capabilities?.email; $('link-account').hidden=!capabilities?.linkIdentity; $('agent-access').hidden=!capabilities?.personalToken; $('access-mode').querySelector('[value="email-code"]').disabled=!emailReady; $('access-mode').value=emailReady?'email-code':'invitation-link'; $('email-capability').textContent=emailReady?'Create invitations, then send them here or copy their links.':'Email delivery is not configured. Link sharing works; anyone with the complete link can open it.'; $('identity').textContent = user.name + ' · Your member ID: ' + user.id; $('signin').hidden = true; $('workspace').hidden = false; document.body.classList.add('connected'); const params = new URLSearchParams(location.search); const destinationMessage = await choose(params.get('pool'), true); if (pool && pool.id === params.get('pool') && params.get('action') === 'share' && pool.role !== 'reader') { document.querySelectorAll('#memories input[type=checkbox]').forEach(box => { box.checked = true; }); updateSelection(); $('share-panel').hidden = false; $('share-title').value = pool.name + ' memories'; $('share-title').focus(); } return destinationMessage; }

$('create-token').onclick = () => run(async()=>{const value=await api('/personal-token',{});$('created-token').value=value.token;$('created-token-label').hidden=false;$('copy-token').hidden=false;});
$('copy-token').onclick=()=>run(()=>navigator.clipboard.writeText($('created-token').value));
$('load-more').onclick = () => run(async () => { const ids=new Set(selected()); const page=await api(route('/memories')+'?cursor='+encodeURIComponent(nextCursor)); memories.push(...page.memories); nextCursor=page.nextCursor; renderMemories(memories); document.querySelectorAll('#memories input').forEach(box=>{box.checked=ids.has(box.value);}); $('load-more').hidden=!nextCursor; });
$('link-form').onsubmit = event => { event.preventDefault(); run(async()=>{await api('/link-identity',{token:$('link-token').value.trim()});$('link-token').value='';return signedIn();}); };
$('memories').onchange = updateSelection;
$('select-all').onclick = () => { const boxes = [...document.querySelectorAll('#memories input[type=checkbox]')]; const check = boxes.some(box => !box.checked); boxes.forEach(box => { box.checked = check; }); updateSelection(); };
$('add-memory').onclick = () => { $('share-panel').hidden = true; $('capture-panel').hidden = false; $('memory-text').focus(); };
$('close-capture').onclick = () => { $('capture-panel').hidden = true; $('add-memory').focus(); };
$('open-share').onclick = () => { $('capture-panel').hidden = true; $('share-panel').hidden = false; $('share-title').focus(); };
$('close-share').onclick = () => { $('share-panel').hidden = true; $('open-share').focus(); };

$('access-login').onclick = () => run(async () => { await api('/access-session', {}); sessionStorage.removeItem('pensieve-signed-out'); return signedIn(); });
$('login').onsubmit = event => { event.preventDefault(); run(async () => { await api('/session', { token: $('token').value.trim() }); $('token').value = ''; sessionStorage.removeItem('pensieve-signed-out'); return signedIn(); }); };
$('logout').onclick = () => run(async () => { const result = await api('/logout', {}); sessionStorage.setItem('pensieve-signed-out','true'); if (result.logoutUrl) location.assign(result.logoutUrl); else location.reload(); });
$('pools').onchange = () => run(choose);
$('create-pool').onsubmit = event => { event.preventDefault(); run(async () => { const created = await api('/pools', { name: $('pool-name').value, visibility: $('visibility').value }); $('pool-name').value = ''; await choose(created.pool.id); $('new-pool').open = false; }); };
$('upload').onchange = () => run(async () => { const file = $('upload').files[0]; if (!file) return; if (file.size > 9_000_000) throw new Error('File exceeds 9 MB'); const text = await file.text(); imported = undefined; if (file.name.endsWith('.json')) { const bundle = JSON.parse(text); if (bundle.format !== 'pensieve/v1' || !Array.isArray(bundle.memories)) throw new Error('Choose a Pensieve v1 bundle or a text file'); imported = bundle; $('memory-text').value = bundle.memories.map(m => m.text).join('\n\n'); $('upload-info').textContent = bundle.memories.length + ' records loaded. Saving unchanged text preserves record IDs and provenance. Editing the preview saves one new reviewed memory.'; } else { $('memory-text').value = text; $('kind').value = 'raw'; $('upload-info').textContent = 'Text loaded for review. Source excerpts are not automatically distilled.'; } });
$('capture').onsubmit = event => { event.preventDefault(); run(async () => { const text = $('memory-text').value; let records; let provenance; if (imported && text === imported.memories.map(m => m.text).join('\n\n')) { records = imported.memories; provenance = imported.provenance; } else { const id = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(crypto.randomUUID() + text)))].map(n => n.toString(16).padStart(2, '0')).join(''); records = [{ id, text, source: 'manual', role: 'user', session: $('conversation').value || 'browser-capture', timestamp: new Date().toISOString(), locator: $('citation').value || 'pensieve:browser-reviewed', project: $('project').value || 'Unspecified project', kind: $('kind').value, synthetic: $('synthetic').checked, ...($('citation').value ? { citations: [$('citation').value] } : {}) }]; } const query = new URLSearchParams(Object.entries(context()).filter(([, v]) => v)); const current = await api(route('/policy') + '?' + query); let target = pool; if (Object.keys(current.policies).length && current.effective.destination === 'private' && pool.visibility !== 'private') { const name = 'Private · ' + pool.name; target = (await api('/pools')).pools.find(p => p.visibility === 'private' && p.name === name) || (await api('/pools', { name, visibility: 'private' })).pool; } await api('/pools/' + encodeURIComponent(target.id) + '/memories', { memories: records, provenance, ...context() }); if (target.id !== pool.id) { await choose(target.id); } $('memory-text').value = ''; imported = undefined; $('upload-info').textContent = 'Saved'; $('capture-panel').hidden = true; await refresh(); }); };
$('policy-form').onsubmit = event => { event.preventDefault(); run(async () => { const scope = $('policy-scope').value; const key = scope === 'team' ? '' : scope === 'repository' ? $('project').value : $('conversation').value; if (scope !== 'team' && !key) throw new Error('Enter the exact project or conversation reference first'); const destination = $('policy-destination').value; const policy = { destination, autoSave: $('autosave').checked, ...(destination === 'shared' ? { pool: pool.id } : {}) }; await api(route('/policy'), { scope, key, policy, ...context() }); await policies(); }); };
$('project').onchange = $('conversation').onchange = () => run(policies);
$('index').onclick = () => run(async () => { const result=await api(route('/index'), {}); return result.queued?'Indexing queued. Search will include these memories when processing finishes.':'Indexing complete'; });
$('search').onsubmit = event => { event.preventDefault(); run(async () => { renderMemories((await api(route('/search'), { query: $('query').value })).hits); }); };
$('show-all').onclick = () => renderMemories(memories);
$('download').onclick = () => run(async () => { const bundle = await api(route('/export'), { ids: selected() }); const url = URL.createObjectURL(new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })); const link = document.createElement('a'); link.href = url; link.download = 'pensieve-memories.json'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); });
$('share').onsubmit = event => { event.preventDefault(); run(async () => { const result = await api(route('/shares'), { accessMode:$('access-mode').value, ids: selected(), title: $('share-title').value, brief: $('brief').value, recipients: $('recipients').value.split(',').map(s => s.trim()).filter(Boolean), days: Number($('days').value) }); $('invitations').replaceChildren(); if(emailReady) addSendButton($('invitations'),result.id); for (const invite of result.invitations) { const row = line($('invitations'), 'p', invite.email + ': '); const email = line(row, 'a', 'Open email draft'); email.href = invite.mailto; const copy = line(row, 'button', 'Copy private invitation'); copy.onclick = () => run(async () => { await navigator.clipboard.writeText(invite.url); }); const link = line(row, 'a', ' Preview recipient view'); link.href = invite.url; link.target = '_blank'; link.rel = 'noopener noreferrer'; } await refresh(); }); };
$('grant').onsubmit = event => { event.preventDefault(); run(async () => { await api(route('/members'), { userId: $('member-id').value.trim(), role: $('member-role').value }); await refresh(); }); };
// Only supported pool/action parameters survive hosted authentication. Never carry
// arbitrary destinations, invitation fragments, or credentials into an auth URL.
function loginHref(endpoint) {
  const current = new URLSearchParams(location.search); const target = new URLSearchParams();
  const requestedPool = current.get('pool');
  if (requestedPool && requestedPool.length <= 200) {
    target.set('pool', requestedPool);
    if (current.get('action') === 'share') target.set('action', 'share');
  }
  return target.size ? endpoint + '?' + new URLSearchParams({ returnTo: '/?' + target }) : endpoint;
}
(async () => {
 const fragment=location.hash.slice(1);history.replaceState(null,'',location.pathname+location.search);
 try {
  const options=await api('/signin-options');
  const hostedLogin=!!options.loginUrl;
  $('access-login').hidden=hostedLogin||!options.openSignup;
  $('customer-login').hidden=!hostedLogin; if(hostedLogin)$('customer-login').href=loginHref('/auth/login');
  $('customer-signup').hidden=!options.signupUrl; $('signup-prompt').hidden=!options.signupUrl;
  if(options.signupUrl)$('customer-signup').href=loginHref('/auth/signup');
  $('personal-login').open=!hostedLogin&&!options.openSignup;
  if(fragment){const token=fragment.startsWith('token=')?new URLSearchParams(fragment).get('token'):fragment;await api('/session',{token});sessionStorage.removeItem('pensieve-signed-out');}
  try{await api('/me');}catch(error){
   if(error.status!==401||hostedLogin||!options.openSignup||sessionStorage.getItem('pensieve-signed-out'))throw error;
   await api('/access-session',{});
  }
  status(await signedIn() || 'Ready');
 }catch{if(fragment){$('personal-login').open=true;status('Could not complete this invitation. Sign in or use your existing invitation token if you have one.');}else{if($('customer-login').hidden&&$('access-login').hidden)$('personal-login').open=true;status('Sign in to open your memories.');}}
})();

async function loadShares(append) {
 if(!append) $('shares').replaceChildren();
 const page=pool.role==='reader'?{shares:[]} : await api(route('/shares')+(append?'?cursor='+encodeURIComponent(nextShareCursor):''));
 nextShareCursor=page.nextCursor; $('load-more-shares').hidden=!nextShareCursor;
 for(const share of page.shares){const row=line($('shares'),'p',share.title+' · '+(share.revoked?'Revoked':'Expires '+new Date(share.expiresAt).toLocaleDateString()));if(!share.revoked){if(emailReady)addSendButton(row,share.id,share.deliveries);const button=line(row,'button','Revoke invitation access');button.onclick=()=>run(async()=>{await api(route('/shares/'+share.id+'/revoke'),{});await refresh();});}}
}
$('load-more-shares').onclick=()=>run(()=>loadShares(true));

async function loadRepositories(cursor) {
  const selectedPool=pool.id; const result=await api('/repositories/list',{poolId:selectedPool,...(cursor?{cursor}:{})});
  if(pool.id!==selectedPool)return; if(!cursor)$('repositories').replaceChildren();
  for(const row of result.items){const repo=row.value;const card=line($('repositories'),'article','');line(card,'h3',repo.name);line(card,'p','Repository ID: '+repo.id);line(card,'p',repo.knowledge?'Published revision: '+repo.knowledge.revision+' · '+repo.knowledge.records+' records':'No published knowledge yet.');
    const check=line(card,'button','Check indexing');check.type='button';check.onclick=()=>run(async()=>{const current=await api('/repositories/get',{repositoryId:repo.id});line(card,'p',current.knowledge?'Search indexing: '+current.knowledge.indexing:'No published knowledge yet.');});
  }
  if(!result.items.length)line($('repositories'),'p','No repositories connected to this pool.');
  if(result.cursor){const more=line($('repositories'),'button','Load more repositories');more.type='button';more.onclick=()=>run(async()=>{more.remove();await loadRepositories(result.cursor);});}
}
$('load-repositories').onclick=()=>run(()=>loadRepositories());
$('connect-repository').onsubmit=event=>{event.preventDefault();run(async()=>{const url=$('repository-url').value.trim(),branch=$('repository-branch').value.trim();if(url&&!branch)throw Error('Choose the Git branch to synchronize.');await api('/repositories/connect',{poolId:pool.id,name:$('repository-name').value,source:url?{kind:'git',url,branch}:{kind:'upload'},autoRefresh:$('repository-auto').checked});await loadRepositories();return 'Repository connected. Synchronize from an authorized producer to publish its knowledge.';});};
