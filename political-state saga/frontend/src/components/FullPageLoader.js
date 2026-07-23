import React from 'react';

// Shared full-screen branded loader — navy/gold theme matching the login page.
// Used for every "the app is getting ready" moment so page loads look identical:
//  - App.js Suspense fallback while a lazy route chunk downloads
//  - Layout.js while tenant branding + RBAC permissions resolve (prevents the
//    sidebar from flashing all items and then filtering them out per permission)
// Uses fixed hsl() brand colours (not the tenant's primaryColor) so it renders
// correctly even outside TenantProvider-styled chrome.
const FullPageLoader = ({ label = 'Loading', subLabel = 'Please wait…' }) => (
  <div className="h-screen w-full flex items-center justify-center bg-gradient-to-br from-[hsl(217,71%,14%)] via-[hsl(217,71%,18%)] to-[hsl(217,71%,14%)] relative overflow-hidden">
    <div className="absolute inset-0 opacity-5">
      <div className="absolute inset-0" style={{ backgroundImage: 'repeating-linear-gradient(45deg, transparent, transparent 35px, rgba(255,255,255,.1) 35px, rgba(255,255,255,.1) 70px)' }} />
    </div>
    <div className="absolute top-0 left-0 w-72 h-72 bg-[hsl(43,96%,50%)] rounded-full filter blur-[120px] opacity-10" />
    <div className="absolute bottom-0 right-0 w-72 h-72 bg-[hsl(217,71%,25%)] rounded-full filter blur-[120px] opacity-25" />

    <div className="relative z-10 flex flex-col items-center gap-5">
      <div className="relative h-16 w-16">
        <div className="absolute inset-0 rounded-full border-2 border-white/10" />
        <div className="absolute inset-0 rounded-full border-2 border-transparent border-t-[hsl(43,96%,50%)] animate-spin" />
        <div className="absolute inset-2 rounded-full border-2 border-transparent border-t-white/40 animate-spin [animation-direction:reverse] [animation-duration:1.2s]" />
      </div>
      <div className="text-center">
        <p className="text-white/90 text-sm font-bold tracking-widest uppercase">{label}</p>
        <p className="text-white/40 text-xs mt-1">{subLabel}</p>
      </div>
    </div>
  </div>
);

export default FullPageLoader;
