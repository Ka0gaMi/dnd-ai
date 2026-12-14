import { mount } from 'svelte';
import App from './App.svelte';
import './app.css';
import { prefs } from './shell/prefs';

// Apply the remembered theme before the first paint; "system" leaves the attribute off.
const savedTheme = prefs.read('theme');
if (savedTheme === 'light' || savedTheme === 'dark') {
  document.documentElement.setAttribute('data-theme', savedTheme);
}

export default mount(App, { target: document.getElementById('app')! });
