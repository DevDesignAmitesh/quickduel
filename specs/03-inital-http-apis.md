-- below are some http apis with pusdocode writen and alos below also mentioned where should we add catching using (redis)
your job is to implement them with this code strcuture (handlers- controller - services - repo)

- in the search friends route
- in the get profile route - leave the games/leaderboard thing as games can change frequently
- in the fetch whoami route - with some ttl

-- create a different package for redis and export functions from there (also choose a decent name as we also goona use it for queue, pub,sub and also gonna integrate bullmq in it, caches etc)
-- create a reusbale package for zod as we gonna need it on frontend too
-- use bycrypt, jsonwebtokens, express, cors, cluster module to run process on each core (not in dev mode)

HTTP_APIS_TO_IMPLEMENT

1.  auth

    a. register

        const { email, password } = req.body;

        const existingUser = await prisma.user.findUnique({ where: { email } })
        if (existingUser) return res.status(403).json({ message: "email already exists" });

        const hashedPassword = hash(password, 4);

        const userName = email.split("@")[0]!;

        const user = await prisma.user.create({ data: { email, password: hashedPassword, userName }})

        res.status(201).json({ message: "register successfull" })

    b. login

        const { email, password } = req.body;

        const existingUser = await prisma.user.findUnique({ where: { email } })
        if (!existingUser) return res.status(403).json({ message: "email not found, please register" });

        const isPasswordValid = compare(password, existingUser.password);

        const token = generateToken({ userId: existingUser.id }, process.env.JWT_SECRET)

        res.status(200).json({ message: "login successfull", token })

2.  friends

    a. send friend request

        const { userId } = req.user;
        const { sendTo } = req.body;  // ID of the user we want to send the request to

        const existingFollowReq = await prisma.follow.findUnique(
            {
                where: {
                    senderId_receverId: {
                        OR: [
                            { senderId: userId, receiverId: sendTo },
                            { senderId: sendTo, receiverId: userId }
                        ]
                    }
                }
             }
        )

        if (existingFollowReq) return res.status(403).json({ message: "request already exists" });

        await prisma.follow.create({ data: { senderId: userId, receiverId: sendTo, status: "PENDING" } })

        return res.json({ message: "request sent successfully"}, sendTo) // we can use it to send notification via websocket from the client (maybe)

    b. accept/reject friend request

        const { sentBy } = req.body;
        const { userId } = req.user;

        const existingFollowReq = await prisma.follow.findUnique(
            {
                where: {
                    senderId_receverId: {
                        { senderId: sentBy, receiverId: userId }
                    },
                    status: "PENDING"
                }
             }
        )

        if (!existingFollowReq) return res.status(404).json({ message: "no request found to accept/reject"})

        await prisma.follow.update({
            where: { senderId: sentBy, receiverId: userId },
            data: { status: "ACCEPTED | REJECTED" } // whatever sent by the user
        })

        return res.status(201).json({ message: "friend request accepted/rejected" });

        c. search friends
        // user will send query only

        await prisma.user.findMany({ where: { username: { includes: { users_query }} })

3.  profile

    a. whoami (just to confirm if the user's token is valid or not and user exists in the db)

        // mostly role of middleware here
        const { userId } = req.user;

        const existingUser = await prisma.user.findUnique({ where: { email } })
        if (!existingUser) return res.status(403).json({ message: "email not found" });

        return res.json(existingUser)

    b. profile (fetching mostly everything: profile details, ratings, previous games) (a little heavy route) (will add catching later for the details other than games as its change frequently changes)

    const { userId } = req.user;

    // computung details like: profile details, ratings, total game played with status of win/loos/die,
    who played with me, data to render comparison between me and my oponent
