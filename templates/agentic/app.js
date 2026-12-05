import { $, say as sayIn } from '../shared/kit.js';
import { mount } from './agentic.js';

$('mode').textContent = 'Live evidence · pay.sh sandbox';
const say = (kind, message, details) => sayIn($('notice'), kind, message, details);
mount($('track'), { say, slip: $('slip') });
