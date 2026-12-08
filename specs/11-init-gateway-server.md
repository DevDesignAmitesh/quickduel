lets create another folder in /apps with the name gateway-server

this is a websocket server using "ws" package and

this will support the following things

-- each server will get a GATEWAY_NODE_ID from .env while starting the server
-- and this server will register itself in the redis, to track is it avilable or not
-- this server will hold inmemory variable of joined users in this
-- before adding user it will verify the user's jwt token
-- token will be avilable like this "ws://localhost:8080?token=bearer some_value"
-- fetching user's details if the token is verified
-- storing users with these types = { username, ws, GATEWAY_NODE_ID }
