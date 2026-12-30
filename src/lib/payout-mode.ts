import { currency } from './types';

type Rates = Record<string, unknown>;

export const payoutModes = {
  HOURLY: 'Por hora',
  SESSION: 'Variável por sessão',
  MONTHLY: 'Fixo mensal',
  COMBINED: 'Fixo mensal + variável por sessão',
};

export function payoutMode(rates: Rates) {
  if (rates.monthly_rate != null) return rates.session_rate != null ? 'COMBINED' : 'MONTHLY';
  return rates.session_rate != null ? 'SESSION' : 'HOURLY';
}

export function payoutRateLabel(rates: Rates) {
  const parts = [];
  if (rates.monthly_rate != null) parts.push(currency(rates.monthly_rate) + ' / mês');
  if (rates.session_rate != null) parts.push(currency(rates.session_rate) + ' / sessão');
  return parts.length ? parts.join(' + ') : currency(rates.hourly_rate) + ' / hora';
}
