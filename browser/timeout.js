export async function withTimeout(operation, milliseconds, message, onTimeout) {
    let timer;
    try {
        return await Promise.race([
            operation,
            new Promise((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(message));
                    onTimeout();
                }, milliseconds);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}
