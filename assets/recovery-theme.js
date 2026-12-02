const themeSelect = document.querySelector('#recovery-theme');

try {
    themeSelect.value = localStorage.getItem('theme') === 'light' ? 'light' : 'dark';
} catch {
    themeSelect.value = 'dark';
}
document.body.classList.toggle('dark', themeSelect.value === 'dark');

themeSelect.addEventListener('change', () => {
    document.body.classList.toggle('dark', themeSelect.value === 'dark');
    try {
        localStorage.setItem('theme', themeSelect.value);
    } catch {
        // The selector still works when site storage is unavailable.
    }
});
