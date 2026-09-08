package com.ledgerflow.app;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.telephony.SmsMessage;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

public class SmsTransactionReceiver extends BroadcastReceiver {

    private static final String CHANNEL = "ledgerflow_transactions";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (!"android.provider.Telephony.SMS_RECEIVED".equals(intent.getAction())) {
            return;
        }

        if (!context
                .getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE)
                .getBoolean("enabled", false)) {
            return;
        }

        Bundle extras = intent.getExtras();

        if (extras == null) {
            return;
        }

        Object[] pdus = (Object[]) extras.get("pdus");

        if (pdus == null) {
            return;
        }

        StringBuilder text = new StringBuilder();
        String format = extras.getString("format");

        for (Object pdu : pdus) {
            SmsMessage message =
                    SmsMessage.createFromPdu((byte[]) pdu, format);

            text.append(message.getMessageBody());
        }

        String smsText = text.toString();
        String lowerCaseText = smsText.toLowerCase();

        if (!(lowerCaseText.contains("debited")
                || lowerCaseText.contains("credited")
                || lowerCaseText.contains("upi")
                || lowerCaseText.contains("paid")
                || lowerCaseText.contains("spent"))) {
            return;
        }

        context.getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE)
                .edit()
                .putString("pending_sms", smsText)
                .apply();

        if (!context
                .getSharedPreferences("ledgerflow_sms", Context.MODE_PRIVATE)
                .getBoolean("notifications", false)) {
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                    CHANNEL,
                    "Transaction Detection",
                    NotificationManager.IMPORTANCE_HIGH
            );

            NotificationManager notificationManager =
                    context.getSystemService(NotificationManager.class);

            if (notificationManager != null) {
                notificationManager.createNotificationChannel(channel);
            }
        }

        Intent open = context.getPackageManager()
                .getLaunchIntentForPackage(context.getPackageName());

        if (open == null) {
            return;
        }

        open.putExtra("ledgerflow_pending_sms", smsText);

        open.addFlags(
                Intent.FLAG_ACTIVITY_SINGLE_TOP
                        | Intent.FLAG_ACTIVITY_CLEAR_TOP
        );

        PendingIntent pendingIntent = PendingIntent.getActivity(
                context,
                1001,
                open,
                PendingIntent.FLAG_UPDATE_CURRENT
                        | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder notification = new NotificationCompat.Builder(
                context,
                CHANNEL
        )
                .setSmallIcon(R.mipmap.ic_launcher)
                .setContentTitle("Transaction detected")
                .setContentText("Tap to review and add the detected transaction")
                .setAutoCancel(true)
                .setContentIntent(pendingIntent)
                .setPriority(NotificationCompat.PRIORITY_HIGH);

        NotificationManagerCompat.from(context).notify(
                (int) (System.currentTimeMillis() % Integer.MAX_VALUE),
                notification.build()
        );
    }
}