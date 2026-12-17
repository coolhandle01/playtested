import { chromium, expect } from 'playwright/test';
import nextEnv from '@next/env';
import assert from 'node:assert/strict';
nextEnv.loadEnvConfig(process.cwd(),false,{info(){},error(){}});
const origin=process.env.TEST_APP_URL||'http://localhost:3000';
const backend=new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
const uid='10000000-0000-0000-0000-000000000001';
const campaign='20000000-0000-0000-0000-000000000001';
const test='cf92325c-2378-4c41-a0fc-8f09794b0806';
const activityImageUrl=new URL('/storage/v1/object/public/game-thumbnails/10000000-0000-0000-0000-000000000001/history-fixture.webp',backend);
activityImageUrl.protocol='https:';
const activitySvg='<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320"><rect width="640" height="320" fill="#153426"/><text x="24" y="170" fill="#77f29b" font-size="32">Playtested artwork test</text></svg>';
const user={id:uid,aud:'authenticated',role:'authenticated',email:'fixture@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:'2026-01-01T00:00:00Z'};
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const token=`${encode({alg:'HS256',typ:'JWT'})}.${encode({sub:uid,exp:Math.floor(Date.now()/1000)+3600,role:'authenticated'})}.fixture-signature`;
const session={access_token:token,refresh_token:'fixture-refresh',expires_in:3600,expires_at:Math.floor(Date.now()/1000)+3600,token_type:'bearer',user};
let evidenceRank=0;
let restrictionReason='Requires Strategy interest';
let claim={id:test,submission_id:null,playtest_id:campaign,status:'in_progress',review_outcome:'pending',review_reason:null,xp_awarded:false};
let failSubmit=true,failRelease=true,failReclaim=true,reclaims=0;let reviewEvents=[],submittedPayloads=[],editedPayload=null,editSaveCalls=0;
let discoveryGames=[{submission_id:campaign,title:'Browser fixture',developer_name:'Fixture developer',genre:'Action',description:'Test movement',game_link:'https://example.test/build.zip',access_type:'download_build',image_url:null,focus_areas:[],platform:'browser'},{submission_id:'20000000-0000-0000-0000-000000000002',title:'Adventure fixture',developer_name:'Fixture developer',genre:'Adventure',description:'Explore',game_link:'https://example.test/adventure',access_type:'browser_game',image_url:null,focus_areas:[],platform:'browser'},{submission_id:'20000000-0000-0000-0000-000000000003',title:'Strategy restricted fixture',developer_name:'Fixture developer',genre:'Strategy',description:'Plan your station',game_link:null,access_type:'browser_game',image_url:null,focus_areas:[],platform:'browser',can_claim:false,restriction_reason:restrictionReason}];
const browser=await chromium.launch({headless:true});
try{
 const context=await browser.newContext();
 await context.addCookies([{name:`sb-${backend.hostname.split('.')[0]}-auth-token`,value:`base64-${encode(session)}`,url:origin}]);
 // Browser requests are mocked; remove fixture cookies before any local-server
 // request so the Next proxy cannot make a real Supabase auth request.
 await context.route('**/*',async route=>{
   const req=route.request(),url=new URL(req.url());
   if(url.host===backend.host&&url.pathname.startsWith('/storage/v1/object/public/game-thumbnails/'))return route.abort();
   if(url.origin===backend.origin){
     const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
     if(req.method()==='OPTIONS')return route.fulfill({status:204,headers});
     let data=null,status=200;
     if(url.pathname.endsWith('/auth/v1/user'))data=user;
     else if(url.pathname.endsWith('/get_my_feedback_usefulness'))data=[];
     else if(url.pathname.endsWith('/get_my_tester_tip_history'))data=[];
     else if(url.pathname.endsWith('/get_my_notifications'))data={notifications:[],unread_count:0};
     else if(url.pathname.endsWith('/profiles'))data={id:uid,role:'user',roles:['tester'],tester_xp:0,developer_xp:0,completed_tests:0};
     else if(url.pathname.endsWith('/approved_games'))data=discoveryGames.filter(game=>game.platform).map(({title,developer_name,platform})=>({title,developer_name,platform}));
     else if(url.pathname.endsWith('/community_game_tests'))data=req.headers().accept?.includes('object')?claim:(claim?[claim]:[]);
     else if(url.pathname.endsWith('/get_testing_capacity_policy'))data={places:4,reservation_hours:72,server_now:new Date().toISOString(),activated_at:new Date().toISOString()};
     else if(url.pathname.endsWith('/get_my_test_reservations'))data={server_now:new Date().toISOString(),claims:claim?[claim]:[]};
     else if(url.pathname.endsWith('/get_my_reservation_reliability'))data={missed_reservations_30d:0,suspended_until:null,server_now:new Date().toISOString()};
     else if(url.pathname.endsWith('/claim_community_game_test')){reclaims++;if(failReclaim){failReclaim=false;status=400;data={message:'This campaign is full',code:'P0001'};}else{claim={...claim,status:'in_progress',reservation_expires_at:new Date(Date.now()+72*3600000).toISOString()};data=test;}}
     else if(url.pathname.endsWith('/start_community_game_test')){claim={...claim,status:'in_progress'};data=null;}
     else if(url.pathname.endsWith('/test_review_events'))data=reviewEvents;
     else if(url.pathname.endsWith('/get_my_testing_progress'))data={rank:evidenceRank,xp:0,accepted:0,reviewed:0,passed:0,genres:['Action']};
     else if(url.pathname.endsWith('/get_discoverable_community_test_games'))data=discoveryGames.map(game=>game.can_claim===false?{...game,restriction_reason:restrictionReason}:game);
      else if(url.pathname.endsWith('/get_campaign_testing_details'))data={minimum_rank:0,testing_genre:'Action',genre_restricted:false,capacity:4,submitted:0,testing:1,available:3};
      else if(url.pathname.endsWith('/get_game_pc_requirements')){const request=req.postDataJSON()?.p_games||[];data=request.filter(game=>game.kind==='campaign'&&game.id===campaign).map(game=>({...game,minimum:{os:'Windows 11'},recommended:{ram_gb:16}}));}
      else if(url.pathname.endsWith('/tester_availability_preferences'))data=[];
      else if(url.pathname.endsWith('/account_pc_specs'))data={specs:null};
      else if(url.pathname.endsWith('/get_my_steam_access_key'))data=null;
     else if(url.pathname.endsWith('/get_my_testing_activity_media'))data=claim?.status==='reviewed'?[{test_id:test,title:'Browser fixture',developer_name:'Fixture developer',image_url:activityImageUrl.href}]:[];
      else if(url.pathname.endsWith('/get_my_private_playtest_evidence'))data=[{document_url:'https://docs.google.com/document/d/LOCAL_DOC_TEST/edit',recording_url:'https://drive.google.com/file/d/LOCAL_VIDEO_TEST/view'}];
     else if(url.pathname.endsWith('/submit_community_game_test_with_evidence')){
        submittedPayloads.push(req.postDataJSON()||{});
       if(failSubmit){status=400;data={message:'Simulated submission failure',code:'P0001'};failSubmit=false;}
       else claim={...claim,status:'submitted'};
     } else if(url.pathname.endsWith('/edit_submitted_community_game_test_with_evidence')){
       editedPayload=req.postDataJSON();assert.equal(editedPayload.p_test_id,claim.id);editSaveCalls++;
       if(claim.status==='submitted'){assert.equal(claim.review_outcome,'pending');claim={...claim,feedback_edit_count:(claim.feedback_edit_count||0)+1};}
       else{assert.equal(claim.status,'reviewed');assert.equal(claim.review_outcome,'accepted');claim={...claim,feedback_edit_count:(claim.feedback_edit_count||0)+1};reviewEvents.push({id:2,test_id:test,kind:'tester_feedback_edited',reason:'Tester edited feedback after administrator reopening.',xp_delta:0});}
       data=claim.feedback_edit_count;
     } else if(url.pathname.endsWith('/release_my_community_game_test')){
       const releasePayload=req.postDataJSON()||{};
       assert.equal(releasePayload.p_test_id,test,'release uses the exact tester reservation ID');
       if(failRelease){status=400;data={message:'Simulated release failure',code:'P0001'};failRelease=false;}
       else claim=null;
     } else throw new Error(`Unmocked Supabase path: ${url.pathname}`);
     return route.fulfill({status,headers,json:data});
   }
   if(url.origin===new URL(origin).origin){
     if(url.pathname==='/api/game-artwork'){
       assert.equal(url.searchParams.get('path'),'10000000-0000-0000-0000-000000000001/history-fixture.webp','Artwork fallback requests only the validated public thumbnail path');
       return route.fulfill({status:200,contentType:'image/svg+xml',body:activitySvg});
     }
     const headers={...req.headers()};delete headers.cookie;return route.continue({headers});
   }
   return route.abort();
 });
 const page=await context.newPage();
 page.setDefaultTimeout(15000);
 await page.goto(`${origin}/tester`);
 await expect(page.getByRole('heading',{name:'Bronze Tester'})).toBeVisible();
 const browserRequirements=page.locator('article').filter({has:page.getByRole('heading',{name:'Browser fixture'})});
 await browserRequirements.locator('summary').filter({hasText:'PC requirements'}).click();
 await expect(browserRequirements.getByText('Minimum',{exact:true})).toBeVisible();
 await expect(browserRequirements.getByText('Recommended',{exact:true})).toBeVisible();
 await expect(browserRequirements.getByText('Windows 11',{exact:true})).toBeVisible();
 await expect(browserRequirements.getByText('16 GB',{exact:true})).toBeVisible();
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('preferred');
 await expect(page.getByRole('heading',{name:'Adventure fixture'})).toHaveCount(0);
 await expect(page.getByRole('heading',{name:'Strategy restricted fixture'})).toHaveCount(0);
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('all');
 await expect(page.getByRole('heading',{name:'Adventure fixture'})).toBeVisible();
 const restricted=page.locator('article').filter({has:page.getByRole('heading',{name:'Strategy restricted fixture'})});
 await expect(restricted.getByText('Requires Strategy interest',{exact:false})).toBeVisible();
 await expect(restricted.getByRole('button',{name:'Requirements not met'})).toBeDisabled();
 await expect(page.getByText('1 game you can test',{exact:true})).toBeVisible();
 await expect(page.getByText('1 game with unmet requirements',{exact:true})).toBeVisible();
 await expect(restricted.getByRole('link',{name:'Edit interests'})).toHaveAttribute('href','/account#testing-interests');
 for(const width of [320,390]){await page.setViewportSize({width,height:900});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await expect(page.getByText('1 game with unmet requirements',{exact:true})).toBeVisible();}
 await page.setViewportSize({width:1280,height:900});
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('Strategy');
 await expect(page.getByText('0 games you can test',{exact:true})).toBeVisible();
 await expect(page.getByText('1 game with unmet requirements',{exact:true})).toBeVisible();
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('Adventure');
 await expect(page.getByText('1 game you can test',{exact:true})).toBeVisible();
 await expect(page.getByText('0 games with unmet requirements',{exact:true})).toBeVisible();
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('all');
 await page.getByRole('button',{name:'Finish feedback'}).click();
 const bugsField=page.getByPlaceholder('Describe any crashes, glitches or technical issues. If you found none, enter None.');
 await page.getByRole('button',{name:'Submit review'}).click();
 await expect(bugsField).toHaveAttribute('aria-invalid','true');
 await expect(bugsField.locator('..')).toContainText('Required. Please complete this field.');
 const selects=page.locator('form select');
 assert.equal(await selects.count(),5);
 for(let i=0;i<5;i++)assert.equal(await selects.nth(i).inputValue(),'');
 await selects.nth(0).selectOption('1');await selects.nth(1).selectOption('definitely_not');await selects.nth(2).selectOption('probably_not');await selects.nth(3).selectOption('2');await selects.nth(4).selectOption('3');
 await page.locator('form input[type="number"]').fill('0');
 const texts=page.locator('form textarea');
 await texts.nth(0).fill('Movement');await texts.nth(1).fill('None');await texts.nth(2).fill('None');await texts.nth(3).fill('Tutorial');
 await expect(bugsField).toHaveAttribute('aria-invalid','false');
 const key=`playtested:feedback-draft:v1:${uid}:${test}`;
 await expect(page.getByRole('progressbar',{name:'Feedback form completion'})).toHaveAttribute('aria-valuenow','10');
 await expect.poll(()=>page.evaluate(k=>!!localStorage.getItem(k),key)).toBe(true);
 const fakeDoc='https://docs.google.com/document/d/LOCAL_DOC_TEST/edit',fakeVideo='https://drive.google.com/file/d/LOCAL_VIDEO_TEST/view';
 await expect(page.getByRole('link',{name:'Download editable Playtested report'})).toHaveAttribute('href','/Playtested_Game_Playtest_Report_Template.docx');
 await expect(page.getByRole('heading',{name:'Additional supporting evidence',exact:true})).toBeVisible();
 const documentInput=page.getByLabel('Additional Playtested report',{exact:false}),recordingInput=page.getByLabel('Gameplay recording',{exact:false});
 const validDraft=await page.evaluate(k=>localStorage.getItem(k),key);
 for(const rank of [0,1,2,3]) {
   evidenceRank=rank;failSubmit=false;claim={...claim,status:'in_progress'};
   await page.evaluate(([k,v])=>localStorage.setItem(k,v),[key,validDraft]);
   await page.reload();await page.getByRole('button',{name:'Finish feedback'}).click();
   await expect(documentInput.locator('..')).toContainText('(optional)');await expect(recordingInput.locator('..')).toContainText('(optional)');
   await expect(documentInput).not.toHaveAttribute('required');await expect(recordingInput).not.toHaveAttribute('required');
   await expect(documentInput).not.toHaveAttribute('aria-required','true');await expect(recordingInput).not.toHaveAttribute('aria-required','true');
   await expect(documentInput).toHaveValue('');await expect(recordingInput).toHaveValue('');
   const attempts=submittedPayloads.length;await page.getByRole('button',{name:'Submit review'}).click();
   await expect.poll(()=>submittedPayloads.length).toBe(attempts+1);
   assert.equal(submittedPayloads.at(-1).p_document_url,null);assert.equal(submittedPayloads.at(-1).p_recording_url,null);
   await expect.poll(()=>page.evaluate(k=>localStorage.getItem(k),key)).toBe(null);
 }
 evidenceRank=0;failSubmit=true;claim={...claim,status:'in_progress'};
 await page.evaluate(([k,v])=>localStorage.setItem(k,v),[key,validDraft]);await page.reload();await page.getByRole('button',{name:'Finish feedback'}).click();
 console.log('PASS mocked browser: Bronze, Silver, Gold and Platinum free feedback submits successfully without supporting links; both fields optional.');

 await page.getByLabel('Additional Playtested report',{exact:false}).fill(fakeDoc);
 await page.getByLabel('Gameplay recording',{exact:false}).fill(fakeVideo);
  const evidenceConsent=page.getByRole('checkbox',{name:/I confirm I have checked/});
  await expect(evidenceConsent).toHaveAttribute('required','');
  assert.equal(await evidenceConsent.evaluate(el=>el.checkValidity()),false,'Evidence links require explicit acknowledgement');
  await evidenceConsent.check();
 await page.getByRole('button',{name:'Submit review'}).click();
 await expect.poll(()=>submittedPayloads.at(-1)?.p_document_url).toBe(fakeDoc);
 assert.equal(submittedPayloads.at(-1)?.p_document_url,fakeDoc);
 assert.equal(submittedPayloads.at(-1)?.p_recording_url,fakeVideo);
 await expect(page.getByText('Simulated submission failure',{exact:false})).toBeVisible();
 assert.ok(await page.evaluate(k=>localStorage.getItem(k),key),'failed submission preserves draft');
 await page.reload();await page.getByRole('button',{name:'Finish feedback'}).click();
 await expect(page.locator('form textarea').nth(0)).toHaveValue('Movement');
 await expect(page.getByLabel('Additional Playtested report',{exact:false})).toHaveValue(fakeDoc);
 await expect(page.getByLabel('Gameplay recording',{exact:false})).toHaveValue(fakeVideo);
  await page.getByRole('checkbox',{name:/I confirm I have checked/}).check();
 await page.getByRole('button',{name:'Submit review'}).click();
 await expect.poll(()=>submittedPayloads.at(-1)?.p_document_url).toBe(fakeDoc);
 assert.equal(submittedPayloads.at(-1)?.p_document_url,fakeDoc);
 assert.equal(submittedPayloads.at(-1)?.p_recording_url,fakeVideo);
 await expect.poll(()=>page.evaluate(k=>localStorage.getItem(k),key)).toBe(null);
 claim={id:test,submission_id:null,playtest_id:campaign,status:'in_progress',review_outcome:'pending',review_reason:null,xp_awarded:false};
 await page.reload();await page.getByRole('button',{name:'Finish feedback'}).click();
 await page.locator('form textarea').nth(0).fill('Keep this draft until release succeeds');
 await page.getByRole('button',{name:'Back to your active tests'}).click();
 await page.getByRole('button',{name:'Release game',exact:true}).click();
 await expect(page.getByRole('dialog',{name:/Release Browser fixture\?/})).toBeVisible();
 await page.getByRole('button',{name:'Release my place'}).click();
 await expect(page.getByText('Simulated release failure',{exact:false})).toBeVisible();
 assert.ok(await page.evaluate(k=>localStorage.getItem(k),key),'failed release preserves draft');
 await page.getByRole('button',{name:'Release game',exact:true}).click();
 await expect(page.getByRole('dialog',{name:/Release Browser fixture\?/})).toBeVisible();
 await page.getByRole('button',{name:'Release my place'}).click();
 await expect.poll(()=>page.evaluate(k=>localStorage.getItem(k),key)).toBe(null);

 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('all');
 await expect(page.getByText('2 games you can test',{exact:true})).toBeVisible();
 restrictionReason='Requires Silver tester rank';await page.reload();
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('all');
 await expect(restricted.getByText('Requires Silver tester rank',{exact:true})).toBeVisible();
 await expect(restricted.getByRole('link',{name:'Edit interests'})).toHaveCount(0);
 restrictionReason='Requires Strategy interest';

 // Expiry preserves the actual editor draft and requires a successful reclaim.
 claim={id:test,submission_id:null,playtest_id:campaign,status:'in_progress',review_outcome:'pending',review_reason:null,xp_awarded:false,reservation_expires_at:new Date(Date.now()+3600000).toISOString()};await page.reload();await expect(page.getByText(/Final 24 hours/)).toBeVisible();await page.getByRole('button',{name:'Finish feedback'}).click();await page.locator('form textarea').nth(0).fill('Preserve my expired draft');await page.getByRole('button',{name:'Back to your active tests'}).click();
 claim={...claim,reservation_expires_at:new Date(Date.now()-1000).toISOString()};await page.reload();await expect(page.getByText('Reservation expired',{exact:true})).toBeVisible();assert(await page.evaluate(k=>localStorage.getItem(k),key));await page.getByRole('button',{name:'Open saved draft'}).click();await expect(page.locator('form textarea').nth(0)).toHaveValue('Preserve my expired draft');await expect(page.getByRole('button',{name:'Submit review'})).toBeDisabled();
 await page.getByRole('button',{name:'Reclaim place',exact:true}).first().click();await expect(page.getByText(/Could not claim this game: This campaign is full/)).toBeVisible();await expect(page.locator('form textarea').nth(0)).toHaveValue('Preserve my expired draft');
 await page.getByRole('button',{name:'Reclaim place',exact:true}).first().click();await expect(page.getByRole('button',{name:'Submit review'})).toBeEnabled();await expect(page.locator('form textarea').nth(0)).toHaveValue('Preserve my expired draft');assert.equal(claim.id,test);assert.equal(reclaims,2);assert(new Date(claim.reservation_expires_at)>new Date());
 for(const width of[1280,390]){await page.setViewportSize({width,height:900});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));}

 // Expiry must not unmount an in-memory editor if browser draft storage is unavailable.
 // Remove the previous scenario's persisted draft so this scenario proves the
 // in-memory editor survives even when browser storage writes are unavailable.
 await page.evaluate(k=>localStorage.removeItem(k),key);
 claim={...claim,reservation_expires_at:new Date(Date.now()+10000).toISOString()};await page.clock.install({time:Date.now()});await page.reload();await page.getByRole('button',{name:'Finish feedback'}).click();await page.evaluate(()=>{window.__draftSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('playtested:feedback-draft:'))throw new Error('Fixture storage unavailable');return window.__draftSet.call(this,key,value)}});await page.locator('form textarea').nth(0).fill('Memory only expired draft');await page.clock.fastForward(11000);await expect(page.getByRole('button',{name:'Submit review'})).toBeDisabled();await expect(page.locator('form textarea').nth(0)).toHaveValue('Memory only expired draft');await expect(page.getByText(/Reservation expired. Your draft is kept/)).toBeVisible();await page.evaluate(()=>{Storage.prototype.setItem=window.__draftSet});

 claim={...claim,status:'reviewed',review_outcome:'accepted',xp_awarded:true,base_xp_amount:60,quality_rubric_version:2,feedback_quality_score:60,review_reason:'Approved',submitted_at:new Date().toISOString(),hours_played:1,overall_score:8,gameplay_score:7,performance_score:6,continue_playing:'definitely',recommend_game:'probably_not',enjoyed_most:'Great movement',frustrations:'Slow menu',bugs_found:'Missing audio cue',biggest_improvement:'Improve tutorial',feedback:'More levels',feedback_edit_count:0};reviewEvents=[{id:1,test_id:test,kind:'accepted',reason:'Approved',xp_delta:60,rubric_version:2,quality_score:60,actual_xp_award:60}];await page.reload();
 const history=page.locator('#testing-activity-'+test);
 await expect(history).toBeVisible();await expect(history.getByText('Overall: 8/10',{exact:true})).toBeVisible();
  const historyArtwork=history.locator('img');
  await expect(historyArtwork).toBeVisible();
   await expect(historyArtwork).toHaveAttribute('src',/\/api\/game-artwork\?path=/);
  await expect.poll(()=>historyArtwork.evaluate(image=>image.naturalWidth)).toBeGreaterThan(0);
  await expect(history.getByText('Artwork unavailable',{exact:true})).toHaveCount(0);
 await expect(history.getByText(/Submitted .*\d{1,2}:\d{2}/)).toBeVisible();await expect(history.getByText('Time played: 1 hours',{exact:true})).toBeVisible();
 await expect(history.getByText(/Not yet rated|Waiting|Not useful|Admin reason:|Quality review reason:/i)).toHaveCount(0);
 await history.locator('h3').click();await expect(history.getByRole('button',{name:'Collapse testing history'})).toHaveAttribute('aria-expanded','true');
 await expect(history.getByText('Continue playing: definitely',{exact:true})).toBeVisible();await expect(history.getByText('Would recommend: probably not',{exact:true})).toBeVisible();
 for(const detail of ['Great movement','Slow menu','Missing audio cue','Improve tutorial','More levels','Gameplay: 7/10','Performance: 6/10'])await expect(history.getByText(detail,{exact:false}).first()).toBeVisible();
  await expect(history.getByRole('link',{name:'Open your report'})).toHaveAttribute('href',fakeDoc);
  await expect(history.getByRole('link',{name:'Watch your recording'})).toHaveAttribute('href',fakeVideo);
 await expect(history.getByRole('button',{name:'Send request'})).toHaveCount(0);
 await expect(history.getByText(/Feedback quality 60%/).first()).toBeVisible();
 await history.locator('summary').click();await expect(history.getByText('60 XP change',{exact:false})).toBeVisible();await expect(history.getByRole('button',{name:'Collapse testing history'})).toBeVisible();
 await history.getByRole('button',{name:'Collapse testing history'}).click();await expect(history.getByRole('button',{name:'Expand testing history'})).toBeVisible();
 await expect(history.getByRole('button',{name:'Edit feedback'})).toHaveCount(0);reviewEvents.push({id:2,test_id:test,kind:'tester_feedback_reopened',reason:'Admin reopened accepted feedback for tester editing.',xp_delta:0});await page.reload();await expect(history.getByRole('button',{name:'Expand testing history'})).toHaveAttribute('aria-expanded','false');const editButton=history.getByRole('button',{name:'Edit feedback'});await expect(editButton).toBeVisible();await editButton.click();await expect(history.getByText('Edit submitted feedback',{exact:true})).toBeVisible();const editForm=history.locator('form[data-playtested-feedback-form]');const evidenceAcknowledgement=editForm.getByRole('checkbox');assert.equal(await evidenceAcknowledgement.getAttribute('required'),'');await evidenceAcknowledgement.check();await editForm.getByRole('button',{name:'Submit review'}).click();await expect.poll(()=>editedPayload).not.toBeNull();await expect(page.getByText(/Your feedback edit has been saved/)).toBeVisible();assert.equal(claim.status,'reviewed');assert.equal(claim.review_outcome,'accepted');assert.equal(claim.base_xp_amount,60);
 claim={...claim,status:'submitted',review_outcome:'pending',feedback_edit_count:0,feedback_usefulness:null};reviewEvents=[];await page.reload();await history.locator('h3').click();
 for(let cycle=1;cycle<=5;cycle++){
   await expect(history.getByText(`${5-cycle+1} edits remaining`,{exact:true})).toBeVisible();await history.getByRole('button',{name:'Edit feedback'}).click();
   const pendingEditForm=history.locator('form[data-playtested-feedback-form]');await expect(pendingEditForm).toBeVisible();await pendingEditForm.getByRole('checkbox').check();await pendingEditForm.getByRole('button',{name:'Submit review'}).click();
   await expect.poll(()=>claim.feedback_edit_count).toBe(cycle);assert.equal(claim.status,'submitted');assert.equal(claim.review_outcome,'pending');
   if(cycle<5)await expect(history.getByRole('button',{name:'Edit feedback'})).toBeEnabled();
 }
 await expect(history.getByText('0 edits remaining',{exact:true})).toBeVisible();await expect(history.getByRole('button',{name:'Edit feedback'})).toBeDisabled();assert.equal(editSaveCalls,6);
 claim=null;
 discoveryGames=Array.from({length:19},(_,index)=>{const gameNumber=19-index;return {submission_id:`40000000-0000-4000-8000-${String(gameNumber).padStart(12,'0')}`,title:`Pagination Game ${String(gameNumber).padStart(2,'0')}`,developer_name:'Pagination Studio',genre:(gameNumber-1)%3===0?'Adventure':'Action',description:`Searchable description ${gameNumber}`,game_link:'https://example.test/game',access_type:'browser_game',image_url:null,focus_areas:[],platform:'browser',published_at:`2026-11-${String(gameNumber).padStart(2,'0')}T00:00:00Z`};});
 await page.reload();
 const cards=page.locator('[data-tester-game]'),pager=page.getByRole('navigation',{name:'Available games pagination'});
 await expect(cards).toHaveCount(9);await expect(cards.first()).toContainText('Pagination Game 01');await expect(pager).toContainText('Page 1 of 3');await expect(cards.first().getByRole('region',{name:'Game PC requirements'})).toHaveCount(0);
 const availableHeading=page.getByRole('heading',{name:'Available to test'}),activityHeading=page.getByRole('heading',{name:'Testing activity'});
 const expectAvailableTop=async()=>{await expect(availableHeading).toBeInViewport();await expect(cards.first()).toBeInViewport();await expect(activityHeading).not.toBeInViewport();};
 await pager.getByRole('button',{name:'Next'}).click();await expect(cards).toHaveCount(9);await expect(cards.first()).toContainText('Pagination Game 10');await expect(pager).toContainText('Page 2 of 3');await expectAvailableTop();
 await pager.getByRole('button',{name:'Next'}).click();await expect(cards).toHaveCount(1);await expect(cards.first()).toContainText('Pagination Game 19');await expect(pager).toContainText('Page 3 of 3');await expect(pager.getByRole('button',{name:'Next'})).toBeDisabled();await expectAvailableTop();
 await pager.getByRole('button',{name:'Previous'}).click();await expect(cards.first()).toContainText('Pagination Game 10');await expect(pager).toContainText('Page 2 of 3');await expectAvailableTop();
 await pager.getByRole('button',{name:'Previous'}).click();await expect(cards.first()).toContainText('Pagination Game 01');await expect(pager).toContainText('Page 1 of 3');await expectAvailableTop();
 await pager.getByRole('button',{name:'Next'}).click();await expect(cards.first()).toContainText('Pagination Game 10');await expectAvailableTop();
 await page.getByLabel('Search available games').fill('Pagination Game 19');await expect(cards).toHaveCount(1);await expect(cards.first()).toContainText('Pagination Game 19');await expect(page.getByRole('navigation',{name:'Available games pagination'})).toHaveCount(0);
 await page.getByLabel('Search available games').fill('');await pager.getByRole('button',{name:'Next'}).click();await pager.getByRole('button',{name:'Next'}).click();
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('Action');await expect(pager).toContainText('Page 1 of 2');await expect(cards).toHaveCount(9);
 await page.getByLabel('Filter test games by platform').selectOption('browser');await expect(cards).toHaveCount(9);await expect(pager).toContainText('Page 1 of 2');
 await page.getByLabel('Filter test games by game genre',{exact:true}).selectOption('all');await expect(cards).toHaveCount(9);await expect(pager).toContainText('Page 1 of 3');
 console.log('PASS Tester Hub pagination: oldest publication first, 19 mocked Browser games, nine cards per page, stable page navigation and final page, heading and first card visible after forward/backward paging, search and platform/genre filters preserved.');
 console.log('PASS accepted history: header and diamond toggle, preserved scores/time/XP history, no reconsideration or unrated badges; nested history stays expanded.');
 console.log('PASS reservation browser: server deadline/final-24h warning, expired activity and freed active slot, disabled expired submission, retained draft after reload/failed reclaim, same-ID successful reclaim and editor continuity; desktop/mobile no overflow. All backend traffic mocked.');
 console.log('PASS: mocked-service browser check — preferred/All genres, blank ratings, drafts after failed submission/reload/release, cleanup after confirmed submission/release. No live Supabase calls.');
}finally{await browser.close();}
