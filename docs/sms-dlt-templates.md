# GoCabxi SMS templates for DLT registration

Register each template below on your DLT portal under the same Entity ID and Sender ID (header) as the
OTP template. After approval, send the **DLT Template ID** of each one so the backend can use it.

**How to register**

- **Template type:** Service Implicit (transactional service messages to customers, vendors and drivers).
- **Content:** copy the text exactly, including spaces and punctuation. `{#var#}` is a variable. Each
  variable can hold up to 30 characters.
- **Currency** is written `Rs.` and not `₹`. The ₹ sign makes the SMS Unicode, which allows only 70
  characters per SMS instead of 160, so each message would cost 2–3 SMS.
- **Length:** with typical values, short ones (trip started, account approved, alerts) fit 1 SMS (160
  characters) and the rest are 2 SMS. None can go beyond 2 SMS, even with every variable at 30 characters.
- **No links** are used. A link has to be whitelisted on DLT first. We can add app links later.

The existing OTP template stays as it is:

```
Your login OTP is {#var#} to login into our website/app Gocabxi . Regards, Gocabxi Taxi Service
```

## Customer

### 1. Booking confirmed (`booking_confirmed`)
Sent after the payment succeeds. Variables: booking reference, pickup date and time, pickup place.
```
Your Gocabxi booking {#var#} is confirmed for {#var#}. Pickup: {#var#}. We will share driver details soon. Regards, Gocabxi Taxi Service
```
Example: *Your Gocabxi booking GCX-7KQ4M2 is confirmed for 30 Dec 10:30 AM. Pickup: T Nagar, Chennai. We will share driver details soon. Regards, Gocabxi Taxi Service*

### 2. Driver assigned (`driver_assigned_customer`)
Variables: booking reference, driver name, driver mobile, vehicle (model and number), trip start OTP.
```
Driver for Gocabxi booking {#var#}: {#var#}, {#var#}. Vehicle: {#var#}. Share start OTP {#var#} with the driver only at pickup. Regards, Gocabxi Taxi Service
```
Example: *Driver for Gocabxi booking GCX-7KQ4M2: Ravi Kumar, 9876543210. Vehicle: Toyota Etios TN01AB1234. Share start OTP 4821 with the driver only at pickup. Regards, Gocabxi Taxi Service*

### 3. Driver arrived (`driver_arrived`)
Variables: booking reference, vehicle number, trip start OTP.
```
Your Gocabxi driver has arrived for booking {#var#}. Vehicle {#var#}. Share start OTP {#var#} to begin the trip. Regards, Gocabxi Taxi Service
```

### 4. Trip started (`trip_started`)
Variables: booking reference, start time.
```
Your Gocabxi trip {#var#} started at {#var#}. Have a safe journey. Regards, Gocabxi Taxi Service
```

### 5. Trip completed (`trip_completed`)
Variables: booking reference, final fare, balance due (0 if fully paid).
```
Your Gocabxi trip {#var#} is completed. Total fare Rs.{#var#}, balance due Rs.{#var#}. Thank you for riding with us. Regards, Gocabxi Taxi Service
```

### 6. Payment received (`payment_received`)
Sent for the booking payment and for a balance payment. Variables: amount, booking reference, payment ID.
```
Payment of Rs.{#var#} received for Gocabxi booking {#var#}. Payment ID {#var#}. Regards, Gocabxi Taxi Service
```

### 7. Booking cancelled (`booking_cancelled_customer`)
Variables: booking reference, refund amount (0 if no refund).
```
Your Gocabxi booking {#var#} is cancelled. Refund due: Rs.{#var#}, credited to your original payment method in 5-7 working days. Regards, Gocabxi Taxi Service
```

### 8. Refund processed (`refund_processed`)
Variables: refund amount, booking reference.
```
Refund of Rs.{#var#} for Gocabxi booking {#var#} is processed. It will reflect in your account in 5-7 working days. Regards, Gocabxi Taxi Service
```

## Vendor

### 9. New booking offer (`vendor_offer`)
Variables: booking reference, from city, to city, pickup date and time, vehicle type, minutes to respond.
```
New Gocabxi booking {#var#}: {#var#} to {#var#} on {#var#}, {#var#}. Accept within {#var#} minutes in the vendor portal. Regards, Gocabxi Taxi Service
```
Example: *New Gocabxi booking GCX-7KQ4M2: Chennai to Vellore on 30 Dec 10:30 AM, Sedan. Accept within 15 minutes in the vendor portal. Regards, Gocabxi Taxi Service*

### 10. Booking cancelled (`booking_cancelled_vendor`)
Variables: booking reference, pickup date and time.
```
Gocabxi booking {#var#} for {#var#} has been cancelled. Please release the driver and vehicle. Regards, Gocabxi Taxi Service
```

### 11. Settlement paid (`settlement_paid`)
Variables: settlement reference, amount, bank UTR.
```
Gocabxi settlement {#var#} of Rs.{#var#} has been paid to your bank account. UTR {#var#}. Regards, Gocabxi Taxi Service
```

### 12. Account approved (`vendor_approved`)
Used for the vendor's account, and also a driver or vehicle approval. Variables: what was approved (e.g. "vendor account", "driver Ravi Kumar", "vehicle TN01AB1234").
```
Your Gocabxi {#var#} is approved. You can now receive bookings. Regards, Gocabxi Taxi Service
```

## Driver

### 13. New trip assigned (`driver_trip_assigned`)
Variables: booking reference, pickup place, pickup date and time, customer name, customer mobile.
```
New Gocabxi trip {#var#}: pickup {#var#} at {#var#}. Customer {#var#}, {#var#}. Open the driver app for details. Regards, Gocabxi Taxi Service
```

### 14. Trip cancelled (`driver_trip_cancelled`)
Variables: booking reference, pickup date and time.
```
Gocabxi trip {#var#} for {#var#} has been cancelled. Do not go for the pickup. Regards, Gocabxi Taxi Service
```

## Operations (GoCabxi staff)

### 15. Action needed (`ops_alert`)
One template for all alerts: no vendor accepted, offer expired, trip exception, refund failed.
Variables: booking reference, what happened (e.g. "no vendor accepted", "trip exception reported").
```
Gocabxi alert: booking {#var#} - {#var#}. Please act in the admin portal. Regards, Gocabxi Taxi Service
```

## Not sent by SMS

- Steps the driver or vendor does themselves, such as arrived, started or completed for the driver, or
  the driver assignment made by the vendor. These appear in their app, so they aren't texted back to them.
- Invoices: shown in the app and sent by email when email is set up.
- Operations: shown in the admin portal. Only `ops_alert` goes by SMS.

## After approval: send these back

| Key | DLT Template ID |
|---|---|
| booking_confirmed | |
| driver_assigned_customer | |
| driver_arrived | |
| trip_started | |
| trip_completed | |
| payment_received | |
| booking_cancelled_customer | |
| refund_processed | |
| vendor_offer | |
| booking_cancelled_vendor | |
| settlement_paid | |
| vendor_approved | |
| driver_trip_assigned | |
| driver_trip_cancelled | |
| ops_alert | |

Template IDs aren't secret. They'll be stored in the database and can be edited by the Super Admin, so a
new or re-approved template needs no redeploy.
