// A household grocery list, kept in this browser (localStorage). No network, no accounts.
const AISLES = [
  { id: 'produce', name: 'Fruit and veg', tone: '#3f8f5a' },
  { id: 'bakery', name: 'Bakery', tone: '#c98b3a' },
  { id: 'dairy', name: 'Dairy and eggs', tone: '#5d86b8' },
  { id: 'meat', name: 'Meat and fish', tone: '#b4513f' },
  { id: 'pantry', name: 'Pantry', tone: '#8a6d4f' },
  { id: 'frozen', name: 'Frozen', tone: '#4aa3a8' },
  { id: 'home', name: 'Household', tone: '#7d6aa8' },
];

const MEALS = [
  { day: 'Mon', dish: 'Lemon chicken traybake', needs: [['Chicken thighs', 'meat'], ['Lemons', 'produce'], ['Baby potatoes', 'produce']] },
  { day: 'Tue', dish: 'Pasta with tomato and basil', needs: [['Spaghetti', 'pantry'], ['Tinned tomatoes', 'pantry'], ['Basil', 'produce'], ['Parmesan', 'dairy']] },
  { day: 'Wed', dish: 'Fish tacos', needs: [['White fish', 'meat'], ['Tortillas', 'bakery'], ['Cabbage', 'produce'], ['Limes', 'produce']] },
  { day: 'Thu', dish: 'Veggie fried rice', needs: [['Rice', 'pantry'], ['Eggs', 'dairy'], ['Frozen peas', 'frozen'], ['Spring onions', 'produce']] },
];

const START = [
  ['Bananas', 'produce'], ['Spinach', 'produce'], ['Sourdough loaf', 'bakery'],
  ['Milk', 'dairy'], ['Greek yogurt', 'dairy'], ['Oats', 'pantry'], ['Dish soap', 'home'],
];

const KEY = 'groceries.v1';
const load = () => {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s && Array.isArray(s.items)) return s;
  } catch {}
  return { items: START.map(([name, aisle]) => ({ name, aisle, got: false })), meals: [] };
};
let state = load();
const save = () => localStorage.setItem(KEY, JSON.stringify(state));

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  for (const k of kids) n.append(k);
  return n;
};

function render() {
  const box = document.getElementById('aisles');
  box.replaceChildren();
  for (const a of AISLES) {
    const items = state.items.filter((i) => i.aisle === a.id);
    if (!items.length) continue;
    const list = el('ul');
    for (const it of items) {
      const b = el('button', { type: 'button', className: `item${it.got ? ' got' : ''}` },
        el('span', { className: 'tick' }), el('span', { textContent: it.name }));
      b.setAttribute('aria-pressed', String(it.got));
      if (it.for) b.append(el('span', { className: 'for', textContent: it.for }));
      b.onclick = () => { it.got = !it.got; save(); render(); };
      list.append(el('li', {}, b));
    }
    const card = el('article', { className: 'aisle' }, el('h2', {}, el('i'), a.name), list);
    card.style.setProperty('--tone', a.tone);
    box.append(card);
  }
  document.getElementById('left').textContent = state.items.filter((i) => !i.got).length;
  document.getElementById('got').textContent = state.items.filter((i) => i.got).length;

  const meals = document.getElementById('meals');
  meals.replaceChildren();
  for (const m of MEALS) {
    const on = state.meals.includes(m.dish);
    const b = el('button', { type: 'button', className: `meal${on ? ' on' : ''}` },
      el('span', { className: 'day', textContent: m.day }),
      el('span', {}, el('span', { className: 'dish', textContent: m.dish }),
        el('span', { className: 'needs', textContent: m.needs.map((n) => n[0]).join(', ') })),
      el('span', { className: 'plus', textContent: on ? '✓' : '+' }));
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', `${m.dish}: ${on ? 'on the list' : 'add what it needs'}`);
    b.onclick = () => toggleMeal(m);
    meals.append(b);
  }
}

function toggleMeal(m) {
  if (state.meals.includes(m.dish)) {
    state.meals = state.meals.filter((d) => d !== m.dish);
    state.items = state.items.filter((i) => i.for !== m.dish || i.got);
  } else {
    state.meals.push(m.dish);
    for (const [name, aisle] of m.needs) {
      if (!state.items.some((i) => i.name.toLowerCase() === name.toLowerCase() && !i.got))
        state.items.push({ name, aisle, got: false, for: m.dish });
    }
  }
  save();
  render();
}

const aisleSelect = document.getElementById('aisle');
for (const a of AISLES) aisleSelect.append(el('option', { value: a.id, textContent: a.name }));
document.getElementById('add').onsubmit = (e) => {
  e.preventDefault();
  const input = document.getElementById('item');
  const name = input.value.trim();
  if (!name) return;
  state.items.push({ name, aisle: aisleSelect.value, got: false });
  input.value = '';
  save();
  render();
};
document.getElementById('clear').onclick = () => {
  state.items = state.items.filter((i) => !i.got);
  save();
  render();
};
render();
