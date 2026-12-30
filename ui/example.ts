import type { Data } from './common.tsx';

// Keep the example out of real profiles, including after leaving practice.
export function exampleRequest(d: Data) {
  if (!d.demo || !Object.values(d.projects).some((p) => p.name === 'Playground' && p.repo)) return;
  const friend = Object.values(d.contacts).find((c) => c.name === 'Noah Brooks' && !c.blocked);
  if (!friend) return;
  return {
    op: 'send',
    title: 'Calendar helper',
    recipients: [friend.key],
    data: {
      type: 'request',
      access: 'edit' as const,
      order: 'parallel',
      project: 'Playground',
      targets: [friend.key],
      body: 'Add isWeekday to Playground. Test weekdays and weekends in UTC, update the guide and send back the changes.',
    },
  };
}
