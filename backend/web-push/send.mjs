import webPush from 'web-push';

if (process.argv[2] === 'generate-env') {
    const { publicKey, privateKey } = webPush.generateVAPIDKeys();
    process.stdout.write(`WEB_PUSH_PUBLIC_KEY=${publicKey}\nWEB_PUSH_PRIVATE_KEY=${privateKey}\n`);
} else if (process.argv[2] === 'generate') {
    process.stdout.write(JSON.stringify(webPush.generateVAPIDKeys()) + '\n');
} else {
    let input = '';
    for await (const chunk of process.stdin) input += chunk;
    const { subscription, payload, vapidDetails } = JSON.parse(input);

    try {
        const response = await webPush.sendNotification(subscription, JSON.stringify(payload), {
            vapidDetails,
            timeout: 8000,
            TTL: 900,
            urgency: 'high',
        });
        process.stdout.write(String(response.statusCode));
    } catch (error) {
        process.stdout.write(String(error.statusCode || 0));
    }
}
