import { Session } from '../core/session';
import { Agent } from './agent';

const FILE = 'walkthrough-demo/inventory.js';

const START = `class Inventory {
  constructor(stock) {
    this.stock = new Map(Object.entries(stock));
  }

  take(sku, qty) {
    this.stock.set(sku, this.stock.get(sku) - qty);
  }
}

module.exports = { Inventory };
`;

/** A scripted run that needs no model. It creates one new folder and never touches your code. */
export class DemoAgent implements Agent {
  async run(_ticket: string, session: Session): Promise<void> {
    let reply = await session.proposePlan('Stop overselling: check stock before taking it.', [
      'Create a small inventory class',
      'Add reserve(), which refuses to go below zero',
    ]);
    if (!reply.startsWith('The user approved')) {
      await session.answer('The demo has a fixed script, so it cannot revise its plan. Run a real ticket to try that.');
      return;
    }
    const steps = [
      { file: FILE, oldText: '', newText: START, what: 'Create the starting code', why: 'take() subtracts without checking, so stock can go negative.' },
      {
        file: FILE,
        oldText: '  take(sku, qty) {\n    this.stock.set(sku, this.stock.get(sku) - qty);\n  }',
        newText: '  reserve(sku, qty) {\n    const left = this.stock.get(sku) ?? 0;\n    if (left < qty) return false;\n    this.stock.set(sku, left - qty);\n    return true;\n  }',
        what: 'Replace take() with reserve()',
        why: 'Check and subtract happen together, and the caller learns whether it worked.',
      },
    ];
    for (const step of steps) {
      reply = await session.applyStep(step);
      // Scripted replies to questions and redirects.
      while (/interrupted with a|only partly typed|Nothing was changed/.test(reply)) {
        if (/a question/.test(reply)) reply = await session.answer('This is the scripted demo, so I can only say: ' + step.why);
        else if (/a redirect/.test(reply)) reply = await session.answer('The demo cannot change direction. Press Resume to carry on.');
        else if (/continue_step/.test(reply)) reply = await session.continueStep();
        else break;
      }
      if (/interrupted with|partly typed/.test(reply)) reply = await session.continueStep();
      else if (reply.startsWith('Nothing was changed') || reply.includes('resumed. Carry on')) {
        if (!session.steps.some((s) => s.what === step.what && s.status === 'applied')) reply = await session.applyStep(step);
      }
      if (reply.startsWith('Stopped:') || reply.startsWith('Rejected:')) throw new Error(reply);
    }
    await session.runTests();
    await session.finish('reserve() now refuses to oversell. Delete the walkthrough-demo folder when you are done.');
  }
}
