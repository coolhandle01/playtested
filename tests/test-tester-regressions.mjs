import ts from 'typescript';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Execute the actual pure helpers from the page, without copying their logic
// or requiring authenticated Supabase/browser state.
const source = await readFile('app/tester/page.tsx','utf8');
const ast = ts.createSourceFile('page.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
const names = ['emptyFeedbackDraft','feedbackDraftKey','readFeedbackDraft','removeFeedbackDraft',
 'feedbackRequiredAnswers','feedbackMissingFields','claimMatchesGame','getTesterGameGroups','resolveTestAccess'];
const functions = ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&names.includes(n.name?.text));
assert.equal(functions.length,names.length);
const storage = new Map();
const context = vm.createContext({URL,window:{localStorage:{removeItem:k=>storage.delete(k),getItem:k=>storage.get(k)??null}}});
vm.runInContext(ts.transpileModule(functions.map(n=>n.getText(ast)).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,context);
const blank = context.emptyFeedbackDraft();
assert.equal(blank.overallScore,'');assert.equal(blank.gameplayScore,'');assert.equal(blank.performanceScore,'');
assert.equal(context.feedbackRequiredAnswers(blank).filter(Boolean).length,0);
const valid={...blank,overallScore:'1',gameplayScore:'2',performanceScore:'3',continuePlaying:'definitely_not',recommendGame:'probably_not',hoursPlayed:'0',enjoyedMost:'Movement',frustrations:'None',bugsFound:'None',biggestImprovement:'Tutorial'};
assert.equal(context.feedbackRequiredAnswers(valid).length,10);
assert.equal(context.feedbackRequiredAnswers(valid).filter(Boolean).length,10);
assert.equal(context.feedbackRequiredAnswers({...valid,overallScore:''}).filter(Boolean).length,9);
const allMissing = Array.from(context.feedbackMissingFields(blank)).sort();
assert.deepEqual(allMissing, [
  'biggestImprovement','bugsFound','continuePlaying','enjoyedMost','frustrations','gameplayScore',
  'hoursPlayed','overallScore','performanceScore','recommendGame',
].sort(), 'A blank review identifies all ten mandatory fields');
const overallOnly = { ...blank, overallScore: '8' };
const remainingMissing = Array.from(context.feedbackMissingFields(overallOnly)).sort();
assert.equal(remainingMissing.length, 9, 'Completing only overall experience still identifies the other nine required answers');
assert.ok(!remainingMissing.includes('overallScore'), 'A completed overall experience score is no longer marked missing');
assert.equal(context.feedbackMissingFields(valid).size, 0, 'A complete valid review has no missing required fields');

for (const label of [
  'Overall, how was your experience? (1 to 10)',
  'Would you continue playing this game?',
  'Would you recommend it to someone who likes this type of game?',
  'Gameplay score (1 to 10)',
  'Performance score (1 to 10)',
  'How long did you actually play?',
  'What did you enjoy most?',
  'What frustrated you or got in the way?',
  'Did you encounter bugs or technical problems?',
  'What is the single biggest thing you would improve?',
]) {
  assert.ok(source.includes(`${label} {requiredBadge}`), `Visible Required marker is present for: ${label}`);
}
assert.match(source, /<form noValidate data-playtested-feedback-form=/, 'Custom feedback validation runs so missing fields can be highlighted');
assert.match(source, /setSubmitAttempted\(true\)/, 'Submitting incomplete feedback enables field highlighting');
assert.match(source, /aria-invalid=\{isMissingRequiredField\(/, 'Missing fields are exposed as invalid to assistive technology');
assert.match(source, /Required\. Please complete this field\./, 'Missing fields show a field-level explanation');
assert.match(source, /setValidationError\("Missing fields are highlighted\."\)/, 'Submission summary uses the concise missing-fields message');
assert.doesNotMatch(source, /Missing fields are highlighted below/, 'Submission summary does not refer to fields being highlighted below');
assert.match(source, /If you found none, enter None\./, 'The required bugs field explicitly allows a None answer');
const saved=JSON.stringify({version:1,accountId:'a',testId:'t',values:valid});
assert.equal(context.readFeedbackDraft(saved,'a','t').gameplayScore,'2');
assert.throws(()=>context.readFeedbackDraft(saved,'b','t'));
assert.throws(()=>context.readFeedbackDraft(saved,'a','other'));
assert.notEqual(context.feedbackDraftKey('a','t'),context.feedbackDraftKey('b','t'));
storage.set(context.feedbackDraftKey('a','t'),saved);assert.equal(context.removeFeedbackDraft('a','t'),true);
const games=[{submission_id:'campaign'},{submission_id:'new'}];
const groups=context.getTesterGameGroups(games,[{id:'claim',playtest_id:'campaign',status:'claimed'}]);
assert.equal(groups.activeGames[0].submission_id,'campaign');assert.equal(groups.availableGames[0].submission_id,'new');
assert.equal(context.resolveTestAccess({game_link:'https://example.test/build.zip',access_type:'download_build'}).type,'download_build');
assert.equal(context.resolveTestAccess({game_link:'https://store.steampowered.com/app/1',access_type:'other'}).type,'steam_game');
assert.equal(context.resolveTestAccess({game_link:'javascript:alert(1)',access_type:'other'}).link,null);
console.log('PASS: actual page helpers — blank ratings, nine-answer progress, concise honest feedback, account/test draft isolation, cleanup, active/available separation and build/Steam link handling. Live-service integration remains a staging check.');

assert.equal(context.getTesterGameGroups(games,[{id:'old-final',playtest_id:'campaign',status:'reviewed',review_outcome:'rejected',retry_available:true}]).availableGames.length,2,'Elapsed server-confirmed cooldown allows discovery despite preserved rejected history');
assert.equal(context.getTesterGameGroups(games,[{id:'cooling',playtest_id:'campaign',status:'reviewed',review_outcome:'rejected',retry_available:false}]).availableGames.length,1,'Cooldown history remains blocking until server confirms eligibility');
