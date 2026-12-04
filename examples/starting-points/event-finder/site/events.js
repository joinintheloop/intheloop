// Sample sources and events. Each source is a named feed the person chose; in a real loop,
// Claude fills these from the places they already look. Days count from the coming Saturday
// (0 = Saturday, 1 = Sunday, 7 = the next Saturday…), so the sample never goes stale.
window.SOURCES = [
  { id: 'library', name: 'Central Library', about: 'Talks, kids’ hours, film nights', tone: '#4f7cff', url: 'https://example.org/library' },
  { id: 'market', name: 'Saturday Farmers’ Market', about: 'Saturday mornings on the square', tone: '#2f9e6a', url: 'https://example.org/market' },
  { id: 'venue', name: 'The High Noon', about: 'Live music, most nights', tone: '#ff6b4a', url: 'https://example.org/music' },
  { id: 'parks', name: 'City parks', about: 'Walks, runs, outdoor movies', tone: '#c58a1f', url: 'https://example.org/parks' },
];

window.EVENTS = [
  { source: 'market', day: 0, time: '7 am', end: '1 pm', title: 'Farmers’ market', where: 'Market Square', free: true },
  { source: 'library', day: 0, time: '10:30 am', end: '11:15', title: 'Saturday story hour', where: 'Central Library, 2nd floor', free: true },
  { source: 'venue', day: 0, time: '8 pm', title: 'The Wildflowers, with Cedar & Pine', where: 'The High Noon', free: false },
  { source: 'parks', day: 1, time: '9 am', end: '10:30', title: 'Lakeshore path walk', where: 'Lakeside Park', free: true },
  { source: 'library', day: 1, time: '2 pm', end: '3:30', title: 'Repair café: bring a broken lamp', where: 'Central Library', free: true },
  { source: 'market', day: 7, time: '7 am', end: '1 pm', title: 'Farmers’ market', where: 'Market Square', free: true },
  { source: 'parks', day: 7, time: '7:30 pm', title: 'Movie in the park: The Princess Bride', where: 'Riverside Park', free: true },
  { source: 'venue', day: 8, time: '7 pm', title: 'Sunday folk session', where: 'The High Noon', free: false },
  { source: 'library', day: 14, time: '11 am', end: 'noon', title: 'Author talk: gardening in a short summer', where: 'Central Library', free: true },
  { source: 'venue', day: 14, time: '9 pm', title: 'Late show: Northern Lights trio', where: 'The High Noon', free: false },
];
