import { expect, test, type Page } from '@playwright/test';
import { adaptive5Fixture } from './helpers/adaptive5';
import { authorizeV2, v2Path } from './helpers/reviewV2';
import negotiation from './fixtures/adaptive5/negotiation-forms.json' with { type: 'json' };
import planning from './fixtures/adaptive5/plan-forms.json' with { type: 'json' };

async function capture(page: Page, name: string, width: number) {
  if (process.env.CORTEX_ADAPTIVE5_CAPTURE) await page.screenshot({
    path:`${process.env.CORTEX_ADAPTIVE5_CAPTURE}/${name}-${width}.png`, animations:'disabled',
  });
}

const composer = (page: Page) => page.getByRole('region',{name:'Response composer'});
const action = (page: Page, name: string) => page.getByRole('button',{name,exact:true});
const comment = (page: Page) => composer(page).getByRole('textbox',{name:'Comment (required)'});
async function switchRecipient(page: Page, from: string, to: string) {
  await composer(page).getByRole('button',{name:`Change response type: Ask ${from}`}).click();
  await page.getByRole('menuitem',{name:`Ask ${to}`}).click();
  await expect(composer(page).getByText(`To: ${to}`)).toBeVisible();
}

const frozenReply = planning[0];
const frozenDirections = [{id:'respond',label:'Respond',continues_review:true,feedback_required:true}];
const frozenFeedback = {...frozenReply.request.feedback,allow_attachments:false};
const frozenForm = {
  ...frozenReply,
  request: {...frozenReply.request, directions:frozenDirections, feedback:frozenFeedback},
  request_schema: {...frozenReply.request_schema, properties:{...frozenReply.request_schema.properties,
    directions:{const:frozenDirections}, feedback:{const:frozenFeedback},
  }},
};

const suggestedReply = 'Start with outage alerts.';
const prefilledDirections = [{...frozenReply.request.directions[0], draft:suggestedReply}];
const prefilledForm = {
  ...frozenReply,
  request: {...frozenReply.request, directions:prefilledDirections},
  request_schema: {...frozenReply.request_schema, properties:{...frozenReply.request_schema.properties,
    directions:{const:prefilledDirections},
  }},
};

const mixedReview = negotiation[1];
const mixedSettings = [
  ...mixedReview.request.settings.map(setting => setting.id === 'share1'
    ? {...setting, applies_to:['ask_requester']} : setting),
  {id:'include_context',control:'boolean',label:'Include context',value:false,
    applies_to:['ask_target','ask_requester'],schema:{type:'boolean'},effect:'Include the discussion context'},
];
const mixedForm = {
  ...mixedReview,
  request: {...mixedReview.request, settings:mixedSettings},
  request_schema: {...mixedReview.request_schema, properties:{...mixedReview.request_schema.properties,
    settings:{const:mixedSettings},
  }},
  response_schema: {...mixedReview.response_schema, oneOf:mixedReview.response_schema.oneOf.map(branch => {
    const direction = branch.properties.direction.const;
    const properties = Object.fromEntries(mixedSettings
      .filter(setting => setting.applies_to.includes(direction)).map(setting => [setting.id, setting.schema]));
    return {...branch, properties:{...branch.properties, settings:{...branch.properties.settings, properties}}};
  })},
};

for (const width of [1440,390]) test.describe(`${width}px`, () => {
  test.use({viewport:{width,height:width<768?844:980},isMobile:width<768,hasTouch:width<768});
  test.beforeEach(async ({page,baseURL}) => authorizeV2(page,baseURL!));

  test('frozen single required response has an inline editor and explicit Send', async ({page}) => {
    const fixture = await adaptive5Fixture(page,frozenForm);
    await page.goto(v2Path);
    await expect(page.getByRole('region',{name:'Review message'}).getByText('Which events matter?',{exact:true})).toBeVisible();
    await expect(comment(page)).toBeVisible();
    await expect(action(page,'Respond')).toHaveCount(0);
    expect(fixture.submissions).toEqual([]);
    await comment(page).fill('Outage alerts.');
    await capture(page,'adaptive5-frozen-reply',width);
    await action(page,'Send').click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toEqual([{direction:'respond',feedback:'Outage alerts.',settings:{},attachments:[]}]);
  });

  test('prefilled required reply starts inline and retains a cleared edit', async ({page}) => {
    const fixture = await adaptive5Fixture(page,prefilledForm);
    await page.goto(v2Path);
    await expect(page.getByRole('region',{name:'Review message'}).getByText('Which events matter?',{exact:true})).toBeVisible();
    await expect(comment(page)).toBeVisible();
    await expect(comment(page)).toHaveValue(suggestedReply);
    await expect(action(page,'Send')).toBeVisible();
    await expect(action(page,'Respond')).toHaveCount(0);
    await capture(page,'adaptive5-prefilled-reply',width);
    await comment(page).clear();
    await page.getByRole('link',{name:'Back to inbox'}).click();
    await page.goBack();
    await expect(comment(page)).toHaveValue('');
    expect(fixture.submissions).toEqual([]);
    await capture(page,'adaptive5-cleared-reply',width);
    await comment(page).fill('Service recovery events.');
    await action(page,'Send').click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toEqual([{direction:'respond',feedback:'Service recovery events.',settings:{},attachments:[]}]);
  });

  test('general edits before choosing a recipient survive switches without sharing files across recipients', async ({page}) => {
    const fixture = await adaptive5Fixture(page,mixedForm);
    await page.goto(v2Path);
    await action(page,'Review settings').click();
    const modal = page.getByRole('dialog',{name:'Review settings'});
    await expect(modal.getByRole('checkbox')).toHaveCount(1);
    await modal.getByRole('checkbox',{name:'Include context'}).check();
    await capture(page,'adaptive5-mixed-settings',width);
    await modal.getByRole('button',{name:'Done'}).click();
    await action(page,'Ask storage').click();
    const evidence = composer(page).getByRole('checkbox',{name:'Send evidence/notes.md'});
    const plan = composer(page).getByRole('checkbox',{name:'Send plan/index.md'});
    await composer(page).getByRole('button',{name:'Review settings'}).click();
    await expect(modal.getByRole('checkbox',{name:'Include context'})).toBeChecked();
    await modal.getByRole('button',{name:'Done'}).click();
    await expect(evidence).not.toBeChecked();
    await expect(plan).toHaveCount(0);
    await evidence.check();
    await switchRecipient(page,'storage','root');
    await expect(plan).not.toBeChecked();
    await expect(evidence).not.toBeChecked();
    await plan.check();
    await switchRecipient(page,'root','storage');
    await expect(evidence).toBeChecked();
    await expect(plan).toHaveCount(0);
    await comment(page).fill('Check the notes.');
    expect(fixture.submissions).toEqual([]);
    await capture(page,'adaptive5-mixed-composer',width);
    await action(page,'Send · Ask storage').click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toEqual([{direction:'ask_target',feedback:'Check the notes.',settings:{share0:true,include_context:true},attachments:[]}]);
  });

  test('native direct reply sends once and leaves multi-action reviews and interviews intact', async ({page}) => {
    const fixture = await adaptive5Fixture(page,planning[0],planning[1],planning[2]);
    await page.goto(v2Path);
    await expect(page.getByRole('region',{name:'Review message'}).getByText('Which events matter?',{exact:true})).toBeVisible();
    await expect(comment(page)).toHaveCount(1);
    const send = action(page,'Send');
    await expect(action(page,'Submit')).toHaveCount(0);
    await send.click();
    expect(fixture.submissions).toEqual([]);
    await comment(page).fill('Outage alerts.');
    await capture(page,'adaptive5-direct-reply',width);
    await send.click({clickCount:2});
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toEqual([{direction:'respond',feedback:'Outage alerts.',settings:{},attachments:[]}]);
    await page.goto(v2Path);
    await expect(page.getByText('Response pending',{exact:true})).toHaveCount(0);
    await expect(action(page,'Respond')).toBeVisible();
    await page.getByRole('link',{name:'checks',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Checks',exact:true})).toBeVisible();
    expect(fixture.documentReads).toContain('plan/tests.md');
    await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
    await action(page,'Generate AskMe questions').click();
    await composer(page).getByRole('button',{name:'Send · Generate AskMe questions'}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toHaveLength(2);
    await page.goto(v2Path);
    await action(page,'Open questions').click();
    await expect(page.getByRole('dialog',{name:'Planning questions'})).toBeVisible();
  });

  test('an inactive destination draft stays discoverable and cleared drafts disappear', async ({page}) => {
    const fixture = await adaptive5Fixture(page,negotiation[0]);
    await page.goto(v2Path);
    await action(page,'Ask storage').click();
    await comment(page).fill('Check the restart guarantee.');
    await switchRecipient(page,'storage','root');
    await comment(page).clear();
    const badge = page.getByTestId('job-story-header').getByText('Draft',{exact:true});
    await expect(badge).toHaveCount(1);

    const goToDrafts = async () => {
      if (width < 768) {
        await composer(page).getByRole('button',{name:'Back',exact:true}).click();
        await expect(composer(page)).toBeHidden();
      }
      await page.getByRole('link',{name:'Back to inbox'}).click();
      if (width < 768) await action(page,'Open navigation').click();
      await page.getByRole('link',{name:'Drafts',exact:true}).click();
    };
    await goToDrafts();
    const saved = page.getByRole('link',{name:'Review response · Check the restart guarantee.'});
    await expect(saved).toBeVisible();
    await capture(page,'adaptive5-inactive-draft',width);
    await saved.click();
    await expect(comment(page)).toHaveValue('');
    await switchRecipient(page,'root','storage');
    await expect(comment(page)).toHaveValue('Check the restart guarantee.');
    await comment(page).clear();
    const share = composer(page).getByRole('checkbox',{name:'Send requests/save/steps.md'});
    await share.check();
    await switchRecipient(page,'storage','root');
    await goToDrafts();
    await page.getByRole('link',{name:'Review response · Review response'}).click();
    await switchRecipient(page,'root','storage');
    await expect(share).toBeChecked();
    await share.uncheck();
    await expect(badge).toHaveCount(0);
    await goToDrafts();
    await expect(page.getByText('No saved drafts')).toBeVisible();
    expect(fixture.submissions).toEqual([]);
  });

  test('native discussion keeps per-cell drafts and sends only the approved message and file', async ({page}) => {
    const fixture = await adaptive5Fixture(page,negotiation[0],negotiation[1]);
    await page.goto(v2Path);
    await expect(page.getByRole('heading',{name:'Restart steps'})).toBeVisible();
    await action(page,'Ask storage').click();
    await expect(composer(page).getByText('To: storage')).toBeVisible();
    await expect(comment(page)).toHaveValue(/We received this bug report from root/);
    const share = composer(page).getByRole('checkbox',{name:'Send requests/save/steps.md'});
    await expect(share).not.toBeChecked();
    await share.check();
    await comment(page).fill('Check the restart guarantee.');
    await switchRecipient(page,'storage','root');
    await expect(share).not.toBeChecked();
    await comment(page).clear();
    await switchRecipient(page,'root','storage');
    await expect(comment(page)).toHaveValue('Check the restart guarantee.');
    await expect(share).toBeChecked();
    await share.uncheck();
    await switchRecipient(page,'storage','root');
    await expect(comment(page)).toHaveValue('');
    if (width < 768) await composer(page).getByRole('button',{name:'Back',exact:true}).click();
    await page.getByRole('link',{name:'Back to inbox'}).click();
    await page.goBack();
    if (width < 768) await action(page,'Ask root').click();
    await expect(comment(page)).toHaveValue('');
    expect(fixture.submissions).toEqual([]);
    await switchRecipient(page,'root','storage');
    await expect(share).not.toBeChecked();
    await share.check();
    await capture(page,'adaptive5-cell-draft',width);
    await composer(page).getByRole('button',{name:'Send · Ask storage'}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toEqual([{direction:'ask_target',feedback:'Check the restart guarantee.',settings:{share0:true},attachments:[]}]);
    await page.goto('/project/v2/jobs/one');
    const sent = page.getByText(/To: storage.*Check the restart guarantee\./).first();
    await expect(sent).toBeVisible();
    await sent.click();
    await expect(page.locator('[aria-label="Accepted response"]').getByText(/Shared file: requests\/save\/steps\.md/)).toBeVisible();
    await capture(page,'adaptive5-sent-history',width);

    await action(page,'Ask storage').click();
    const evidence = composer(page).getByRole('checkbox',{name:'Send evidence/notes.md'});
    const plan = composer(page).getByRole('checkbox',{name:'Send plan/index.md'});
    await expect(share).not.toBeChecked();
    await expect(evidence).not.toBeChecked();
    await expect(plan).not.toBeChecked();
    await evidence.check();
    await plan.check();
    await plan.uncheck();
    await comment(page).fill('Review these notes only.');
    await composer(page).getByRole('button',{name:'Send · Ask storage'}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions[1]).toEqual({direction:'ask_target',feedback:'Review these notes only.',settings:{share0:true},attachments:[]});
  });

  test('answering retires other recipient drafts without carrying them into the successor', async ({page}) => {
    const fixture = await adaptive5Fixture(page,negotiation[0],negotiation[1]);
    await page.goto(v2Path);
    await action(page,'Ask root').click();
    await comment(page).fill('Unsent root draft from the first round.');
    await composer(page).getByRole('checkbox',{name:'Send requests/save/steps.md'}).check();
    await switchRecipient(page,'root','storage');
    await comment(page).fill('Check the restart guarantee.');
    await composer(page).getByRole('button',{name:'Send · Ask storage'}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions).toEqual([{direction:'ask_target',feedback:'Check the restart guarantee.',settings:{},attachments:[]}]);

    if (width < 768) await action(page,'Open navigation').click();
    await page.getByRole('link',{name:'Drafts',exact:true}).click();
    await expect(page.getByText('No saved drafts')).toBeVisible();
    if (width < 768) await expect(page.getByText('Response submitted',{exact:true})).toBeHidden();
    await capture(page,'adaptive5-answered-drafts',width);

    await page.goBack();
    await page.getByRole('link',{name:'root: Adaptive5 fixture'}).click();
    await expect(page.getByTestId('job-story-header').getByText('Draft',{exact:true})).toHaveCount(0);
    await action(page,'Ask root').click();
    await expect(comment(page)).toHaveValue(negotiation[1].request.directions[1].draft!);
    const steps = composer(page).getByRole('checkbox',{name:'Send requests/save/steps.md'});
    const evidence = composer(page).getByRole('checkbox',{name:'Send evidence/notes.md'});
    await expect(steps).not.toBeChecked();
    await expect(evidence).not.toBeChecked();
    await comment(page).fill('A fresh reply for the second round.');
    await capture(page,'adaptive5-successor-reply',width);
    expect(fixture.submissions).toHaveLength(1);
    await composer(page).getByRole('button',{name:'Send · Ask root'}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions[1]).toEqual({direction:'ask_requester',feedback:'A fresh reply for the second round.',settings:{},attachments:[]});
  });

  test('starting the child and approving merge require separate confirmations', async ({page}) => {
    const fixture = await adaptive5Fixture(page,negotiation[1],negotiation[3]);
    await page.goto(v2Path);
    await action(page,'Ask storage').click();
    await composer(page).getByRole('checkbox',{name:'Send evidence/notes.md'}).check();
    await composer(page).getByRole('checkbox',{name:'Send plan/index.md'}).check();
    await composer(page).getByRole('checkbox',{name:'Send plan/index.md'}).uncheck();
    await composer(page).getByRole('button',{name:'Change response type: Ask storage'}).click();
    await page.getByRole('menuitem',{name:'Start storage work'}).click();
    expect(fixture.submissions).toEqual([]);
    await expect(composer(page).getByRole('checkbox')).toHaveCount(0);
    expect(fixture.childStarted).toBe(false);
    await composer(page).getByRole('button',{name:'Start storage work',exact:true}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.childStarted).toBe(true);
    expect(fixture.submissions).toEqual([{direction:'launch',feedback:'',attachments:[],settings:{}}]);
    await page.goto(v2Path);
    await action(page,'Approve merge').click();
    expect(fixture.submissions).toHaveLength(1);
    await composer(page).getByRole('button',{name:'Approve merge',exact:true}).click();
    await expect(page).toHaveURL(/\/jobs\?inbox=reviews$/);
    expect(fixture.submissions[1]).toEqual({direction:'merge',feedback:'',attachments:[],settings:{}});
  });
});
