/* Copyright (c) 2026 Moggcord contributors. SPDX-License-Identifier: GPL-3.0-or-later */
'use strict';
(async () => {
  const code=document.getElementById('code'), status=document.getElementById('status'), approve=document.getElementById('approve');
  const supplied=new URL(location.href).searchParams.get('code');
  if(supplied && /^[A-Fa-f0-9]{12}$/.test(supplied)) sessionStorage.setItem('client-tags-pair-code',supplied.toUpperCase());
  code.value=sessionStorage.getItem('client-tags-pair-code') || '';
  try {
    const response=await fetch('/api/auth/session',{credentials:'same-origin',cache:'no-store'}), data=await response.json();
    if(!data.user) {document.getElementById('account').textContent='Du bist noch nicht angemeldet.';document.getElementById('login').hidden=false;return;}
    document.getElementById('account').textContent=`Angemeldet als @${data.user.username}.`;approve.disabled=false;
  } catch {status.textContent='Anmeldung konnte nicht geprüft werden. Bitte erneut laden.';return;}
  document.getElementById('pair').addEventListener('submit',async event=>{
    event.preventDefault();approve.disabled=true;
    try {
      const response=await fetch('/api/plugins/clienttags/device/approve',{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Moggcord-Request':'1'},body:JSON.stringify({code:code.value.trim().toUpperCase()})});
      if(!response.ok) throw new Error('Der Code ist abgelaufen, wurde bereits verwendet oder ist ungültig. Bitte im Client einen neuen Code anfordern.');
      sessionStorage.removeItem('client-tags-pair-code');status.textContent='Verbunden. Du kannst zum Moggcord-Client zurückkehren. Die Verbindung wird dort spätestens beim nächsten Abgleich übernommen.';
    } catch(error) {status.textContent=error.message;approve.disabled=false;}
  });
})();
