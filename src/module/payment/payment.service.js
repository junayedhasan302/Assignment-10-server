import Stripe from 'stripe';

let customStripeClient = null;
let cachedStripeClient = null;

export function setStripeClient(client) {
  customStripeClient = client;
}

export function getStripeClient() {
  if (customStripeClient) {
    return customStripeClient;
  }
  const secretKey = process.env.STRIPE_SECRET_KEY;
  if (!secretKey || secretKey.includes('placeholder')) {
    return null;
  }
  if (!cachedStripeClient) {
    cachedStripeClient = new Stripe(secretKey);
  }
  return cachedStripeClient;
}
