// Vercel Speed Insights initialization
// This script injects the Speed Insights tracking for performance monitoring
(function() {
  // Initialize Speed Insights tracking
  window.si = window.si || function () { (window.siq = window.siq || []).push(arguments); };
  
  // Load the Speed Insights script
  // The script will be automatically served by Vercel at /_vercel/speed-insights/script.js
  // when the application is deployed to Vercel
  if (typeof window !== 'undefined' && window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
    var script = document.createElement('script');
    script.defer = true;
    script.src = '/_vercel/speed-insights/script.js';
    document.head.appendChild(script);
  }
})();
