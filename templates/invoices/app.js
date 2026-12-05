import { $, applyReadiness, say as sayIn } from '../shared/kit.js';
import { mount } from './invoices.js';

$('mode').textContent = 'Live · devnet test USDC';
const say = (kind, message, details) => sayIn($('notice'), kind, message, details);
const readiness = await applyReadiness($('readiness'));
mount($('track'), { say, slip: $('slip'), ready: readiness?.state === 'ready' });
