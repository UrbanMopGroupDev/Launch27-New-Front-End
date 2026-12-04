// November 2026, UrbanMop Ottawa Residential: the 33 churn events the Total churn tile counted
// on Dec 4, as reviewed by hand. Names are made up and cleaner names in the reasons are replaced;
// the reason text is otherwise as written in Launch27. `served` = the client had a completed
// visit before the churn date. `expect` is the manual review's reason code.
// The manual review: 33 events, 1 LuxoClean transfer (now not churn), 2 never served,
// 4 signup mismatches, 1 move, 1 non-payment -> 32 total, 8 excluded, 24 service.
export const NOV_2026_BASE = { all: 327, prepaid: 86, payg: 241 };
export const NOV_2026 = [
  { reason: 'Cheaper provider', served: false, plan: 'payg', expect: 'never_served' },
  { reason: 'I need to suspend cleaning services. I will contact you when I am ready to resume.', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'Not required right now', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'Important medical appointment on date of cleaning and new 8-9 AM arrival doesn’t work for us', served: true, plan: 'payg', expect: 'availability_capacity' },
  { reason: '.', served: true, plan: 'payg', expect: 'unknown' },
  { reason: 'They did not subscribed for recurring services.', served: true, plan: 'payg', expect: 'signup_mismatch' },
  { reason: 'Client is moving', served: true, plan: 'payg', expect: 'moved_away' },
  { reason: "Assigned cleaner is not available and we don't have areplacement cleaner available with the same arrival time | Client decided to cancel instead of rescheduling the booking | Will resume next visit", served: true, plan: 'payg', expect: 'availability_capacity' },
  { reason: 'Requested to cancel recurring services starting tomorrow, as they are expecting Robin, and Robin is no longer working with UrbanMop', served: true, plan: 'payg', expect: 'cleaner_change' },
  { reason: 'Client mentioned that she never signed up for recurring cleaning services and would prefer to book only when needed.', served: true, plan: 'payg', expect: 'signup_mismatch' },
  { reason: 'Transferred to LC.', served: false, plan: 'payg', expect: 'luxo_transfer' },
  { reason: 'Budget cuts', served: true, plan: 'payg', expect: 'price' },
  { reason: 'Price increase', served: true, plan: 'payg', expect: 'price' },
  { reason: 'Client is requesting to cancel recurring booking', served: true, plan: 'payg', expect: 'unknown' },
  { reason: 'Not required at the moment.', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'Client canceled.', served: true, plan: 'payg', expect: 'unknown' },
  { reason: 'After her last prepaid cleaning on November 19, she will not be renewing her service and would like to cancel all recurring appointments. I asked for feedback regarding the quality of the cleaning and scheduling, and she had no complaints. She shared that everything went smoothly, scheduling via tex', served: true, plan: 'payg', expect: 'plan_ended' },
  { reason: 'Not satisfied with our service. He decided to hire another cleaning company, declined reduced offer.', served: true, plan: 'payg', expect: 'quality' },
  { reason: 'Home is not ready', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'Did not sign up for a monthly cleaning service with UrbanMop - we had signed up for a three cleaning summer special only. Please cancel this immediately.', served: true, plan: 'payg', expect: 'signup_mismatch' },
  { reason: 'Financial reasons', served: true, plan: 'payg', expect: 'price' },
  { reason: 'Service not needed at frequency originally expected.', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'The client only wants to schedule a one-time deep cleaning on December 18 for now | No recurring services', served: true, plan: 'payg', expect: 'signup_mismatch' },
  { reason: 'Outstanding payment - Blacklisted', served: true, plan: 'payg', expect: 'nonpayment_blacklist' },
  { reason: 'The 48 hr cancellation timeframe is too difficult to manage with a busy household with schedules that change frequently.', served: true, plan: 'payg', expect: 'policy' },
  { reason: 'No longer needed for the time being', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'Please cancel the subscription as I do not want to book another cleaning.', served: true, plan: 'payg', expect: 'unknown' },
  { reason: 'Will wait for Sam.', served: true, plan: 'payg', expect: 'cleaner_change' },
  { reason: 'We would like to try another cleaning service.', served: true, plan: 'payg', expect: 'quality' },
  { reason: 'Please take note that I am suspending my cleaning on a monthly basis from now on. I might going back to cleaning later.', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'I will be away.', served: true, plan: 'payg', expect: 'paused_no_need' },
  { reason: 'Prepaid plan ended, not renewed', served: true, plan: 'prepaid', expect: 'plan_ended' },
  { reason: 'Prepaid plan ended, not renewed', served: false, plan: 'prepaid', expect: 'never_served' },
];
