package com.ledgerflow.app;

import android.content.*;
import android.os.Bundle;
import android.telephony.SmsMessage;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Build;

public class SmsTransactionReceiver extends BroadcastReceiver {
  private static final String CHANNEL="ledgerflow_transactions";
  @Override public void onReceive(Context context, Intent intent) {
    if (!"android.provider.Telephony.SMS_RECEIVED".equals(intent.getAction())) return;
    if (!context.getSharedPreferences("ledgerflow_sms",Context.MODE_PRIVATE).getBoolean("enabled",false)) return;
    Bundle b=intent.getExtras(); if(b==null) return;
    Object[] pdus=(Object[])b.get("pdus"); if(pdus==null) return;
    StringBuilder text=new StringBuilder(); String format=b.getString("format");
    for(Object p:pdus){ SmsMessage m=SmsMessage.createFromPdu((byte[])p,format); text.append(m.getMessageBody()); }
    String s=text.toString(); String l=s.toLowerCase();
    if(!(l.contains("debited")||l.contains("credited")||l.contains("upi")||l.contains("paid")||l.contains("spent"))) return;
    context.getSharedPreferences("ledgerflow_sms",Context.MODE_PRIVATE).edit().putString("pending_sms",s).apply();
    if(!context.getSharedPreferences("ledgerflow_sms",Context.MODE_PRIVATE).getBoolean("notifications",true)) return;
    if(Build.VERSION.SDK_INT>=26){ NotificationChannel c=new NotificationChannel(CHANNEL,"Transaction Detection",NotificationManager.IMPORTANCE_HIGH); context.getSystemService(NotificationManager.class).createNotificationChannel(c); }
    Intent open=context.getPackageManager().getLaunchIntentForPackage(context.getPackageName()); if(open==null)return; open.putExtra("ledgerflow_pending_sms",s); open.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP|Intent.FLAG_ACTIVITY_CLEAR_TOP);
    PendingIntent pi=PendingIntent.getActivity(context,1001,open,PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
    NotificationCompat.Builder nb=new NotificationCompat.Builder(context,CHANNEL).setSmallIcon(com.ledgerflow.app.R.mipmap.ic_launcher).setContentTitle("Transaction detected").setContentText("Tap to review and add the detected transaction").setAutoCancel(true).setContentIntent(pi).setPriority(NotificationCompat.PRIORITY_HIGH);
    NotificationManagerCompat.from(context).notify((int)(System.currentTimeMillis()%Integer.MAX_VALUE),nb.build());
  }
}
