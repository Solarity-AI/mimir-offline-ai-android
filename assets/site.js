/* Progressive enhancement for Mimir · Offline AI.
   Closes the compact mobile navigation disclosure after an in-page section jump or Escape press. */
(function () {
  'use strict';
  var nav = document.querySelector('.nav-disclosure');
  if (!nav) return;

  nav.addEventListener('click', function (event) {
    var link = event.target && event.target.closest ? event.target.closest('a') : null;
    if (link && nav.hasAttribute('open')) {
      nav.removeAttribute('open');
    }
  });

  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && nav.hasAttribute('open')) {
      nav.removeAttribute('open');
      var toggle = nav.querySelector('summary');
      if (toggle) toggle.focus();
    }
  });
})();
